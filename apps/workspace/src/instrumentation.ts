// Runs once when the server starts (Next.js instrumentation hook).
import type { ReleaseManifest, ServiceFactPolicyGate } from '@bos/activity-server';

import type { WorkspaceEnv } from './lib/env';

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // `next build` loads this file too, without the runtime env.
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  // Stop on a missing or invalid env (an upgrade that skipped bootstrap-prod has no OIDC_CLIENT_SECRET): a server that
  // started anyway reports healthy while every sign-in and refresh fails. The error names variables, never values.
  const { getEnv } = await import('./lib/env');
  let env: WorkspaceEnv | undefined;
  try {
    env = getEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  const { startValkeyInstanceWatch } = await import('./lib/valkey-instance.server');
  startValkeyInstanceWatch();
  if (!env) return;
  // Diagnostics is opt-in at both levels: global env mode must be on, and user-scoped facts are
  // only emitted from api.ts when the session's diagnostic binding has optIn=true. Off loads
  // nothing from @bos/activity-server and starts no writer.
  const mode = env.DIAG_ACTIVITY_MODE ?? 'off';
  if (mode === 'off') return;
  const environment = env.DIAG_ENV ?? process.env.NODE_ENV ?? 'production';
  const { hasValidServiceFactSinkConfig, readReleaseManifest, startActiveServiceFacts } =
    await import('@bos/activity-server');
  // Service facts only leave the process over the private https mTLS listener (/facts).
  // Fail closed: no transport credentials means no writer, no Redis traffic and no marker.
  const sinkConfig = {
    ...(env.DIAG_INGEST_URL ? { ingestUrl: env.DIAG_INGEST_URL } : {}),
    ...(env.DIAG_MTLS_CERT_FILE ? { mtlsCertFile: env.DIAG_MTLS_CERT_FILE } : {}),
    ...(env.DIAG_MTLS_KEY_FILE ? { mtlsKeyFile: env.DIAG_MTLS_KEY_FILE } : {}),
    ...(env.DIAG_MTLS_CA_FILE ? { mtlsCaFile: env.DIAG_MTLS_CA_FILE } : {}),
  };
  if (!hasValidServiceFactSinkConfig(sinkConfig)) return;
  const { ACTIVITY_POLICY_CACHE_MS } = await import('@bos/contracts/constants');
  const { evaluateActivityPolicy, readValkeyActivityPolicy } = await import('@bos/bff-core');
  const { getRedis } = await import('./lib/session');
  let policyAllowed = false;
  let policyCheckedAt = 0;
  let refreshInFlight: Promise<boolean> | null = null;
  const refreshPolicy = (): Promise<boolean> => {
    if (refreshInFlight) return refreshInFlight;
    const run = (async (): Promise<boolean> => {
      try {
        const { killSwitch, stored } = await readValkeyActivityPolicy(
          getRedis(),
          environment,
          'workspace',
        );
        const effective = evaluateActivityPolicy({
          envMode: mode,
          killSwitch,
          stored,
          // Scoped facts carry their own opt-in proof (refused unless optIn=true at emit);
          // the service-level policy still requires active, unexpired policy and no kill switch.
          optIn: true,
          hasAlias: true,
        });
        policyAllowed = effective.mode !== 'off';
      } catch {
        policyAllowed = false;
      }
      policyCheckedAt = Date.now();
      return policyAllowed;
    })();
    refreshInFlight = run;
    void run.finally(() => {
      if (refreshInFlight === run) refreshInFlight = null;
    });
    return run;
  };
  await Promise.race([
    refreshPolicy(),
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 1_500);
      timer.unref?.();
    }),
  ]);
  const refreshTimer = setInterval(() => {
    if (Date.now() - policyCheckedAt >= ACTIVITY_POLICY_CACHE_MS) void refreshPolicy();
  }, ACTIVITY_POLICY_CACHE_MS);
  refreshTimer.unref?.();
  const policyGate: ServiceFactPolicyGate = {
    canEmit: () => {
      if (Date.now() - policyCheckedAt > ACTIVITY_POLICY_CACHE_MS) {
        void refreshPolicy();
        return false;
      }
      return policyAllowed;
    },
    canSend: () => refreshPolicy(),
  };
  let manifest: ReleaseManifest | null = null;
  const manifestPath = process.env.BOS_RELEASE_MANIFEST;
  if (manifestPath) {
    try {
      const { readFileSync } = await import('node:fs');
      manifest = readReleaseManifest(readFileSync(manifestPath, 'utf8'));
    } catch {
      manifest = null;
    }
  }
  const build = env.DIAG_BUILD_ID ?? manifest?.webBuild ?? manifest?.build ?? 'unknown';
  startActiveServiceFacts({
    service: 'workspace',
    environment,
    build,
    mode,
    manifest,
    policyGate,
    ...(env.DIAG_INGEST_URL ? { ingestUrl: env.DIAG_INGEST_URL } : {}),
    ...(env.DIAG_MTLS_CERT_FILE ? { mtlsCertFile: env.DIAG_MTLS_CERT_FILE } : {}),
    ...(env.DIAG_MTLS_KEY_FILE ? { mtlsKeyFile: env.DIAG_MTLS_KEY_FILE } : {}),
    ...(env.DIAG_MTLS_CA_FILE ? { mtlsCaFile: env.DIAG_MTLS_CA_FILE } : {}),
  });
}

function headerRequestId(headers: unknown): string | undefined {
  if (headers === null || typeof headers !== 'object') return undefined;
  const getter = (headers as { get?: unknown }).get;
  if (typeof getter === 'function') {
    try {
      const value = (getter as (name: string) => unknown).call(headers, 'x-request-id');
      return typeof value === 'string' ? value : undefined;
    } catch {
      return undefined;
    }
  }
  const record = headers as Record<string, unknown>;
  const value = record['x-request-id'] ?? record['X-Request-Id'];
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

/**
 * Next server error hook: classifies missing Server Actions and other request errors into
 * allow-listed codes before emitting an unscoped operational fact. Never emits raw messages,
 * stacks, headers, bodies, credentials or Server Action ids.
 */
export async function onRequestError(
  err: unknown,
  request: { headers?: unknown; method?: string } | undefined,
): Promise<void> {
  try {
    const { classifyError, emitActiveServiceFact, isValidRequestId } =
      await import('@bos/activity-server');
    const classified = classifyError(err);
    const rawRequestId = headerRequestId(request?.headers);
    const requestId = isValidRequestId(rawRequestId) ? rawRequestId : undefined;
    emitActiveServiceFact({
      kind: 'error',
      stage: classified.stage,
      result: 'failure',
      ...(requestId ? { requestId } : {}),
      detail: {
        classification: classified.code,
        errorFamily: classified.errorFamily,
        digest: classified.digest,
        trigger: 'next_request_error',
      },
    });
  } catch {
    // Diagnostics must never mask or alter the framework error path.
  }
}
