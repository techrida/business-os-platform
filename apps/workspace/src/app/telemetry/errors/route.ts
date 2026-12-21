import { PageErrorReportSchema } from '@bos/contracts';

import { createTelemetryPost } from '../_lib/forward';

// The session lives in Valkey (ioredis), which needs the Node.js runtime.
export const runtime = 'nodejs';

/**
 * Browser to workspace to API, like the vitals route. The error page sends the reference it showed; the API
 * counts it and writes one log line.
 */
export const POST = createTelemetryPost({
  maxBytes: 1024,
  parse: (raw) => {
    const parsed = PageErrorReportSchema.safeParse(raw);
    return parsed.success ? [parsed.data] : null;
  },
  upstreamPath: '/v1/telemetry/errors',
});
