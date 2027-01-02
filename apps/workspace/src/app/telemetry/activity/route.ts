import { type ActivityTransport, createActivityPost, createActivityTransport } from '@bos/bff-core';

import { getEnv } from '@/lib/env';
import { getRedis, readForDiagnostics } from '@/lib/session';

type ActivityMode = 'off' | 'structured' | 'synthetic';

interface CachedTransport {
  key: string;
  transport: ActivityTransport;
}

let cachedTransport: CachedTransport | undefined;

function transportKey(env: ReturnType<typeof getEnv>): string {
  return [
    env.DIAG_INGEST_URL ?? '',
    env.DIAG_MTLS_CERT_FILE ?? '',
    env.DIAG_MTLS_KEY_FILE ?? '',
    env.DIAG_MTLS_CA_FILE ?? '',
  ].join('\n');
}

/** Partial mTLS configuration and HTTPS without a full client identity fail closed. */
export function transportConfigError(env: ReturnType<typeof getEnv>): boolean {
  const ingestUrl = env.DIAG_INGEST_URL;
  if (!ingestUrl) return true;
  let protocol: string;
  try {
    protocol = new URL(ingestUrl).protocol;
  } catch {
    return true;
  }
  const files = [env.DIAG_MTLS_CERT_FILE, env.DIAG_MTLS_KEY_FILE, env.DIAG_MTLS_CA_FILE];
  const provided = files.filter((value) => typeof value === 'string' && value.trim() !== '').length;
  if (provided !== 0 && provided !== 3) return true;
  if (protocol === 'https:' && provided !== 3) return true;
  if (protocol !== 'https:' && provided !== 0) return true;
  return false;
}

function getTransport(env: ReturnType<typeof getEnv>): ActivityTransport | null {
  if (transportConfigError(env)) return null;
  const key = transportKey(env);
  if (cachedTransport?.key === key) return cachedTransport.transport;
  try {
    const transport = createActivityTransport({
      ingestUrl: env.DIAG_INGEST_URL as string,
      mtlsCertFile: env.DIAG_MTLS_CERT_FILE,
      mtlsKeyFile: env.DIAG_MTLS_KEY_FILE,
      mtlsCaFile: env.DIAG_MTLS_CA_FILE,
    });
    cachedTransport = { key, transport };
    return transport;
  } catch {
    return null;
  }
}

export async function POST(req: Request): Promise<Response> {
  const env = getEnv();
  const mode: ActivityMode = env.DIAG_ACTIVITY_MODE ?? 'off';
  if (mode === 'off') {
    return Response.json(
      { error: 'diagnostics_off' },
      { status: 403, headers: { 'cache-control': 'no-store' } },
    );
  }
  const transport = getTransport(env);
  if (!transport) {
    return Response.json(
      { error: 'transport_unavailable' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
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
    transport,
  });
  return handler(req);
}
