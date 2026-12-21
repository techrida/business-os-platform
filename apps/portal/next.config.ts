import path from 'node:path';

import type { NextConfig } from 'next';

const isDev = process.env.NODE_ENV === 'development';

// The monorepo root. Standalone output only copies files under this root, and pnpm keeps
// workspace packages (@bos/contracts) outside apps/portal, so tracing must start higher up.
const monorepoRoot = path.join(__dirname, '../..');

// Where this build writes. The gate sets BOS_NEXT_DIST_DIR so its build lands in a scratch folder (`.next-gate`) and
// never overwrites the `.next` a dev server is using.
const scratchDistDir = process.env.BOS_NEXT_DIST_DIR;
if (scratchDistDir !== undefined && !/^\.next-[a-z0-9-]{1,40}$/.test(scratchDistDir)) {
  throw new Error(`BOS_NEXT_DIST_DIR must look like ".next-<name>", got "${scratchDistDir}"`);
}

// Pages get their policy, with a per-request nonce and the run-time issuer, from src/proxy.ts. This fixed policy
// covers only responses the proxy does not see (files, API routes, sign-in route handlers, previews, requests with
// a body), so it allows no inline script and posts only to this app. 'unsafe-eval' is not needed there.
const contentSecurityDirectives = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  // The PDF viewer's pdf.js worker is a bundled same-origin asset. No blob: and no CDN.
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
];
const contentSecurityPolicy = [...contentSecurityDirectives, "frame-ancestors 'none'"].join('; ');
// The pdf.js worker embeds OpenJPEG as WebAssembly to decode JPEG 2000 images in PDFs. Under CSP3,
// a same-origin HTTP(S) worker enforces its own response's policy, so scoping 'wasm-unsafe-eval'
// only to the emitted worker asset lets OpenJPEG compile without relaxing any page or allowing eval().
const pdfWorkerPolicy = [
  ...contentSecurityDirectives.map((directive) =>
    directive === "script-src 'self'" ? "script-src 'self' 'wasm-unsafe-eval'" : directive,
  ),
  "frame-ancestors 'none'",
].join('; ');

// Build profile. `production` (default) is what ships. `dev` is a compiled build that still carries
// the dev layer and writes to `.next-devtools` so it never collides with production `.next`.
const buildProfile = process.env.BOS_BUILD_PROFILE ?? 'production';
if (buildProfile !== 'dev' && buildProfile !== 'production') {
  throw new Error(`BOS_BUILD_PROFILE must be "dev" or "production", got "${buildProfile}"`);
}
const devBuild = buildProfile === 'dev';

// Bake the namespace into development builds. All cookie reads and writes must use the
// same names even if the service environment changes between build and start.
const cookieNamespace = isDev || devBuild ? process.env.BOS_DEV_COOKIE_NAMESPACE : undefined;
if (cookieNamespace !== undefined && !/^[a-z][a-z0-9-]{0,31}$/.test(cookieNamespace)) {
  throw new Error('Invalid BOS_DEV_COOKIE_NAMESPACE');
}

const devTools = isDev || devBuild;
const nextConfig: NextConfig = {
  pageExtensions: devTools ? ['dev.ts', 'tsx', 'ts'] : ['tsx', 'ts'],
  env: {
    BOS_DEV_TOOLS: devTools ? '1' : '0',
    BOS_PORTAL_COOKIE_PREFIX: cookieNamespace
      ? `__Host-bos_${cookieNamespace}_portal`
      : '__Host-bos_portal',
  },
  distDir: scratchDistDir ?? (devBuild ? '.next-devtools' : '.next'),
  output: 'standalone',
  // Show images as they are: nothing resizes them on the server, so the image library (sharp) stays out of the build.
  images: { unoptimized: true },
  outputFileTracingRoot: monorepoRoot,
  // Turbopack (the default bundler) has its own root setting. Keep it equal to the tracing
  // root so Next does not warn about two different roots.
  turbopack: { root: monorepoRoot },
  poweredByHeader: false,

  // @bos/pdf-viewer and @bos/signature-pad ship TypeScript source and CSS without a dist build, so Next compiles them.
  transpilePackages: [
    '@bos/bff-core',
    '@bos/pdf-viewer',
    '@bos/signature-pad',
    '@bos/dev-accounts',
  ],

  // `next build` type-checks only the app. The full tsconfig.json also covers e2e/ and the
  // test configs; the e2e specs import apps/workspace/e2e helpers, whose dependencies the
  // filtered Docker install does not provide. `pnpm typecheck` still uses tsconfig.json.
  typescript: { tsconfigPath: 'tsconfig.build.json' },

  headers() {
    return Promise.resolve([
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: contentSecurityPolicy },
        ],
      },
      {
        // Only the bundled pdf.js worker asset needs WebAssembly compilation for OpenJPEG JPX decoding.
        source: '/_next/static/media/:file(pdf\\.worker\\..*\\.mjs)',
        headers: [{ key: 'Content-Security-Policy', value: pdfWorkerPolicy }],
      },
    ]);
  },
};

export default nextConfig;
