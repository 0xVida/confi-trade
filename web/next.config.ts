import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  outputFileTracingRoot: import.meta.dirname,
  serverExternalPackages: ["@aztec/bb.js", "@noir-lang/noir_js"],

  // keep circuits, crs and dynamically loaded bb.js/noir worker + wasm files in the serverless bundle
  outputFileTracingIncludes: {
    "/api/desk": [
      "./circuits/**/*",
      "./crs/**/*",
      "./node_modules/@aztec/bb.js/dest/node/**/*",
      "./node_modules/@noir-lang/acvm_js/nodejs/*.wasm",
      "./node_modules/@noir-lang/noirc_abi/nodejs/*.wasm",
    ],
  },
};

export default nextConfig;
