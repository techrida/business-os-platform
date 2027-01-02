import { createActivityPost, createActivityTransport } from '@bos/bff-core';

import { getEnv } from '@/lib/env';
import { getRedis, readForDiagnostics } from '@/lib/session';

export async function POST(req: Request): Promise<Response> {
  const env = getEnv();
  const mode = env.DIAG_ACTIVITY_MODE ?? 'off';
  if (mode === 'off' || !env.DIAG_INGEST_URL) {
    return Response.json(
      { error: 'diagnostics_off' },
      { status: 403, headers: { 'cache-control': 'no-store' } },
    );
  }
  const handler = createActivityPost({
    surface: 'workspace',
    environment: env.DIAG_ENV ?? process.env.NODE_ENV ?? 'production',
    service: 'workspace',
    webBuild: env.DIAG_BUILD_ID ?? 'unknown',
    envMode: mode,
    expectedOrigin: new URL(env.WORKSPACE_PUBLIC_URL).origin,
    readForDiagnostics,
    getRedis,
    resolveBinding: async (proj) => proj.diagBinding ?? null,
    transport: createActivityTransport({
      ingestUrl: env.DIAG_INGEST_URL,
      mtlsCertFile: env.DIAG_MTLS_CERT_FILE,
      mtlsKeyFile: env.DIAG_MTLS_KEY_FILE,
      mtlsCaFile: env.DIAG_MTLS_CA_FILE,
    }),
  });
  return handler(req);
}
