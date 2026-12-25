import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["https://parallel-hurricane-undo-expression.trycloudflare.com","https://bachelor-asking-gif-edwards.trycloudflare.com", "https://proceeds-eagle-gravity-performance.trycloudflare.com" ,"https://mono-translated-closes-fixed.trycloudflare.com", "https://explicit-ready-breakfast-nirvana.trycloudflare.com", "https://puny-donuts-work.loca.lt", "https://puny-worlds-stare.loca.lt", "https://seven-guests-kick.loca.lt", "https://new-insects-dig.loca.lt"],

  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**",
      },
    ],
  },
};

export default nextConfig;