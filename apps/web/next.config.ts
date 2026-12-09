import type { NextConfig } from 'next';

// Read when the Next server starts (dev) or builds (prod): set API_INTERNAL_URL before either.
const apiUrl = process.env.API_INTERNAL_URL ?? 'http://localhost:3001';

// shortcut: Next injects inline bootstrap scripts, so script-src needs 'unsafe-inline' until a per-request nonce
// is added. Everything else is locked to our own origin: no third-party scripts, images, frames or form targets.
const csp = [
  "default-src 'self'",
  // React's dev build needs eval for stack traces; production does not get it.
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const config: NextConfig = {
  poweredByHeader: false,
  // E2E sets its own build folder so it can run while `pnpm dev` is open (Next allows one dev server per folder).
  distDir: process.env.NEXT_DIST_DIR || '.next',
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
          // Ignored over plain http (local); effective once served over https.
          { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
        ],
      },
    ];
  },
  // The browser only ever talks to this origin; /api/* is proxied to the NestJS API.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl}/:path*` }];
  },
};

export default config;
