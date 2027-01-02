import { createActivityLeasePost } from '@bos/bff-core';

import { getEnv } from '@/lib/env';
import { getRedis, readForDiagnostics } from '@/lib/session';

export async function POST(req: Request): Promise<Response> {
  const env = getEnv();
  const handler = createActivityLeasePost({
    surface: 'portal',
    environment: env.DIAG_ENV ?? process.env.NODE_ENV ?? 'production',
    webBuild: env.DIAG_BUILD_ID ?? 'unknown',
    envMode: env.DIAG_ACTIVITY_MODE ?? 'off',
    expectedOrigin: new URL(env.PORTAL_PUBLIC_URL).origin,
    readForDiagnostics,
    getRedis,
    resolveOptIn: async (proj) => proj.diagBinding?.optIn ?? false,
  });
  return handler(req);
}
