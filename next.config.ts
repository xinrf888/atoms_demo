import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 部署只需要 .next/standalone 这一份产物（ADR-0007）
  output: "standalone",
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
