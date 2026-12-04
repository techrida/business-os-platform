// Runs once when the server starts (Next.js instrumentation hook).
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // `next build` loads this file too, without the runtime env.
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  // Stop on a missing or invalid env (an upgrade that skipped bootstrap-prod has no OIDC_CLIENT_SECRET): a server that
  // started anyway reports healthy while every sign-in and refresh fails. The error names variables, never values.
  const { getEnv } = await import('./lib/env');
  try {
    getEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  const { startValkeyInstanceWatch } = await import('./lib/valkey-instance.server');
  startValkeyInstanceWatch();
}
