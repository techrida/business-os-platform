// Zod v4 probes `new Function("")` on first `z.object()` construction unless `jitless` is enabled.
// Even though Zod swallows the throw, Chromium still dispatches a `securitypolicyviolation`
// (`script-src eval`) under our strict nonce CSP. Setting the flag via `globalThis.__zod_globalConfig`
// avoids importing Zod on pages that do not use it while preventing CSP violations on pages that do.
const zodGlobal = globalThis as { __zod_globalConfig?: { jitless?: boolean } };
if (zodGlobal.__zod_globalConfig) {
  zodGlobal.__zod_globalConfig.jitless = true;
} else {
  zodGlobal.__zod_globalConfig = { jitless: true };
}

// Dev-only tooling. Next.js inlines process.env.NODE_ENV and BOS_DEV_TOOLS (next.config.ts `env`) at
// build time, so in a production-profile build this condition is statically false and the bundler drops the branch together with the
// dynamic import. The dev menu is then absent from every emitted file.
if (process.env.NODE_ENV === 'development' || process.env.BOS_DEV_TOOLS === '1') {
  void import('@bos/dev-accounts/dev-menu');
}

export {};
