import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: {
    domains: ['placehold.co']
  },

  webpack: (config, { isServer }) => {
    config.module.exprContextCritical = false;
    // MathLive only runs in a browser and offers no server build to resolve.
    if (isServer) config.resolve.alias.mathlive$ = false;
    return config;
  },
};

export default nextConfig;
