import path from "node:path";
import type { NextConfig } from "next";

// Where the Next.js server forwards /api/* calls. Read at build time and baked into
// the standalone server, so production images pass it as a Docker build argument.
const apiInternalUrl = process.env.API_INTERNAL_URL ?? "http://localhost:3001";

const nextConfig: NextConfig = {
  output: "standalone",
  // npm workspaces hoist dependencies to the repo root, so trace files from there.
  outputFileTracingRoot: path.join(process.cwd(), "../.."),
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  rewrites: async () => {
    return {
      beforeFiles: [
        {
          source: "/api/:path*",
          destination: `${apiInternalUrl}/:path*`,
        },
      ],
    };
  },
};

export default nextConfig;
