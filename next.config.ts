import type { NextConfig } from "next";

// Baseline security response headers (audit N-02). Defined in
// lib/security-headers.ts so proxy.ts can apply the same set to responses it
// issues itself (redirects), which this headers() table does not cover.
//
// The Content-Security-Policy is NOT set here anymore: it is nonce-based and
// built per request in lib/csp.ts, set by proxy.ts (see audit N-02 follow-up).
// Routes excluded from the proxy matcher (api / _next static / favicon) do
// not get a CSP — none of them serve documents.
import { securityHeaders } from "./lib/security-headers";

const nextConfig: NextConfig = {
  // Enable standalone output for Docker
  output: 'standalone',

  // Do not advertise the server framework (removes X-Powered-By header)
  poweredByHeader: false,
  // Disable Next's implicit trailing-slash 308 redirect: it fires BEFORE the
  // proxy (and before next.config headers() apply), so it carries no
  // security headers. With this flag, proxy.ts issues that redirect itself
  // with the full header set (audit N-02 follow-up). Paths outside the proxy
  // matcher (api / _next static / favicon) simply skip that redirect — their
  // behavior is up to normal route resolution, e.g. /api/health/ still
  // matches the route handler and returns 200 (verified on Next 16).
  skipTrailingSlashRedirect: true,
  // Enable React strict mode
  reactStrictMode: true,
  
  // Disable Next.js built-in image optimization (/_next/image).
  // Condenser does not use next/image; all images are rendered via native
  // <img> elements or CSS backgrounds and proxied/resized through the
  // dedicated imagehoster service (steemitimages.com / steemitdevimages.com).
  // Leaving the optimizer enabled unnecessarily exposes /_next/image as a
  // server-side fetch proxy (SSRF / DNS-rebinding attack surface, see
  // IN-1985 / IN-1986). Setting unoptimized: true makes Next.js return 404
  // for /_next/image and removes the need for remotePatterns.
  // If <Image> is adopted later, configure a custom loader pointing at
  // imagehoster instead of re-enabling the built-in optimizer.
  images: {
    unoptimized: true,
  },
  
  // Server external packages (moved from experimental)
  serverExternalPackages: ['@steemit/steem-js'],

  // Dev-only: extra origins allowed to reach the dev server (HMR websocket
  // included). Next.js blocks non-localhost dev origins by default; set
  // NEXT_DEV_ALLOWED_ORIGINS="192.168.1.10,host.local" when accessing the
  // dev server from another machine on the LAN.
  allowedDevOrigins: process.env.NEXT_DEV_ALLOWED_ORIGINS?.split(',').map((s) => s.trim()).filter(Boolean),
  
  // Turbopack configuration (Next.js 16 default)
  turbopack: {
    // Empty config to silence warning
  },
  
  // Transpile packages if needed
  transpilePackages: [],

  // Baseline security response headers on every route, including /api/*
  // route handlers and static assets (audit N-02). See securityHeaders.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
