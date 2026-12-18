import { VitalsBatchSchema, VitalsSchema } from '@bos/contracts';

import { createTelemetryPost } from '../_lib/forward';

// The session lives in Valkey (ioredis), which needs the Node.js runtime.
export const runtime = 'nodejs';

/**
 * Browser to workspace to API. The browser never talks to the API directly: the workspace
 * holds the access token, validates the sample, and forwards it with the user's identity.
 */
export const POST = createTelemetryPost({
  maxBytes: 2048,
  parse: (raw) => {
    // A page sends its samples together. A tab opened before that change sends one sample, so that is still taken.
    const batch = VitalsBatchSchema.safeParse(raw);
    if (batch.success) return batch.data;
    const single = VitalsSchema.safeParse(raw);
    return single.success ? [single.data] : null;
  },
  upstreamPath: '/v1/telemetry/vitals',
});
