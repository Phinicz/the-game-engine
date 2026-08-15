import type { NextConfig } from "next";

const config: NextConfig = {
  // node:sqlite + fs writes need the real node runtime, not the edge bundler
  serverExternalPackages: [],
  experimental: { serverActions: { bodySizeLimit: "10mb" } },
};

export default config;
