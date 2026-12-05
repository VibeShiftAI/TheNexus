import type { NextConfig } from "next";
import { config as dotenvConfig } from "dotenv";
import path from "path";
import { resolveEndpoints } from "@praxis/contract";

// ═══════════════════════════════════════════════════════════════
// ENVIRONMENT VARIABLE LOADING
// ═══════════════════════════════════════════════════════════════
// Load environment variables from parent directory's .env file
// This handles the monorepo structure where:
//   - TheNexus/.env contains all secrets (backend + frontend)
//   - TheNexus/dashboard/ is the Next.js app subdirectory
//
// In production (Netlify), env vars are set via the platform UI,
// so this only affects local development.
// ═══════════════════════════════════════════════════════════════

const parentEnvPath = path.resolve(__dirname, "..", ".env");
dotenvConfig({ path: parentEnvPath });

// No environment variable validation needed — auth removed, local SQLite only.
const praxisChatTimeoutMs = Number.parseInt(process.env.PRAXIS_CHAT_TIMEOUT_MS || "", 10) || 20 * 60 * 1000;

const nextConfig: NextConfig = {
  // Verification builds can point elsewhere (NEXT_DIST_DIR=.next-verify) so
  // `next build` never clobbers the live dev server's .next on this machine.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // Allow Cloudflare Tunnel domain to access Next.js dev server
  allowedDevOrigins: ['nexus.vibeshiftai.com'],
  // Next's dev-mode indicator (the round "N" button) sits in the bottom-left
  // corner, where the status dock lives (components/status-dock.tsx, task
  // 488d899a); the live :3000 is `next dev`, so it covered the dock's Live chip
  // and display size control there. This hides the button only: Next still
  // shows its issues badge and error overlay when a build or render fails.
  devIndicators: false,
  // Transpile local shared package
  transpilePackages: ['@praxis/contract'],
  // `@praxis/contract` is the sibling checkout ../../nexus-shared. Turbopack
  // resolves symlinks to their real path and refuses modules outside the
  // project root (this repo, inferred from the root package-lock.json), so the
  // dashboard installs the package as a real copy via `install-links=true` in
  // ./.npmrc. predev/prebuild refresh it from the sibling build in the owning
  // checkout (every page 500'd on 2026-09-03 while it was a symlink). Do NOT
  // "fix" this by setting `turbopack.root` instead: on Next 16.1.6 an explicit
  // root made every postcss run lose its `from` path, so Tailwind resolved
  // from the wrong directory and the dev server never finished compiling.
  experimental: {
    proxyTimeout: praxisChatTimeoutMs + 60 * 1000,
  },
  env: {
    // No Supabase env vars needed — auth removed
  },
  async rewrites() {
    // API proxy configuration
    const apiUrl = resolveEndpoints({ NEXUS_API_URL: process.env.NEXT_PUBLIC_API_URL }).nexus;

    return [
      // Socket.IO is routed directly by Cloudflare Tunnel to port 4000
      // (path-based ingress rule in ~/.cloudflared/config.yml)
      // Everything else to Node.js
      {
        source: "/api/:path*",
        destination: `${apiUrl}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
