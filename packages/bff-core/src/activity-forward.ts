import { randomUUID } from 'node:crypto';

import {
  ActivityBatchSchema,
  scrubSecretShape,
  type ActivityIngestEnvelope,
} from '@bos/contracts';
import {
  ACTIVITY_CONTRACT_VERSION,
  ACTIVITY_MAX_BATCH_BYTES,
  ACTIVITY_RATE_LIMITS,
  DIAG_RL_KEY,
  type ActivitySurface,
} from '@bos/contracts/constants';
import type { Redis } from 'ioredis';

import { evaluateActivityPolicy, readValkeyActivityPolicy } from './activity-policy';
import type { DiagnosticsSessionProjection } from './session-store';

export interface ActivityTransport {
  send: (envelope: ActivityIngestEnvelope) => Promise<{ status: number; body: Record<string, unknown> }>;
}

/** Atomic check-before-admit fixed-window counter. Rejected calls never extend the TTL. */
const RATE_LIMIT_LUA = `
local tabKey, userKey, tenantKey = KEYS[1], KEYS[2], KEYS[3]
local tabLim, userLim, tenantLim, ttlSec = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4])
local tc = tonumber(redis.call('GET', tabKey) or '0')
local uc = tonumber(redis.call('GET', userKey) or '0')
local nc = tonumber(redis.call('GET', tenantKey) or '0')
if tc >= tabLim or uc >= userLim or nc >= tenantLim then
  local rt = redis.call('TTL', tabKey)
  if rt < 1 then rt = 1 end
  return {0, rt}
end
tc = redis.call('INCR', tabKey)
if tc == 1 then redis.call('EXPIRE', tabKey, ttlSec) end
uc = redis.call('INCR', userKey)
if uc == 1 then redis.call('EXPIRE', userKey, ttlSec) end
nc = redis.call('INCR', tenantKey)
if nc == 1 then redis.call('EXPIRE', tenantKey, ttlSec) end
return {1, 0}
`;

export async function checkActivityRateLimit(
  redis: Pick<Redis, 'eval'>,
  appPrefix: 'ws' | 'pt',
  tenantId: string,
  userId: string,
  tabId: string,
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  try {
    const res = (await redis.eval(
      RATE_LIMIT_LUA,
      3,
      DIAG_RL_KEY(appPrefix, 'tab', tabId),
      DIAG_RL_KEY(appPrefix, 'user', userId),
      DIAG_RL_KEY(appPrefix, 'tenant', tenantId),
      String(ACTIVITY_RATE_LIMITS.tabPerMinute + ACTIVITY_RATE_LIMITS.tabBurst),
      String(ACTIVITY_RATE_LIMITS.userPerMinute),
      String(ACTIVITY_RATE_LIMITS.tenantPerMinute),
      '60',
    )) as [number, number];
    return { allowed: res[0] === 1, retryAfterSec: Math.max(1, res[1] ?? 1) };
  } catch {
    // Fail closed if rate limiter store is unavailable.
    return { allowed: false, retryAfterSec: 5 };
  }
}

async function readBoundedBody(req: Request, maxBytes: number): Promise<string | null> {
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function json(status: number, body: Record<string, unknown>, extraHeaders?: Record<string, string>): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...extraHeaders } });
}

export interface ActivityPostOptions {
  surface: ActivitySurface;
  environment: string;
  service: string;
  webBuild: string;
  envMode: 'off' | 'structured' | 'synthetic';
  expectedOrigin: string;
  readForDiagnostics: () => Promise<DiagnosticsSessionProjection | null>;
  getRedis: () => Redis;
  /** Resolve internal tenant/org/user/optIn binding from the verified session projection. */
  resolveBinding: (proj: DiagnosticsSessionProjection) => Promise<{
    tenantId: string;
    organizationId: string;
    userId: string;
    optIn: boolean;
  } | null>;
  transport: ActivityTransport;
}

export function createActivityPost(opts: ActivityPostOptions): (req: Request) => Promise<Response> {
  const appPrefix: 'ws' | 'pt' = opts.surface === 'workspace' ? 'ws' : 'pt';

  return async function POST(req: Request): Promise<Response> {
    // 1. Cross-origin check: browsers always send Origin on a same-origin POST, so require it.
    const origin = req.headers.get('origin');
    if (origin === null || origin !== opts.expectedOrigin) {
      return json(403, { error: 'origin_forbidden' });
    }

    // 2. Reject compressed or non-JSON bodies
    if (req.headers.get('content-encoding')) {
      return json(415, { error: 'encoding_not_supported' });
    }
    const contentType = req.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return json(415, { error: 'unsupported_media_type' });
    }

    // 3. Hard env-off short circuit (zero store work)
    if (opts.envMode === 'off') {
      return json(403, { error: 'diagnostics_off' });
    }

    // 4. Token-free session check (no sliding TTL, no token refresh, no presence update)
    let session: DiagnosticsSessionProjection | null;
    try {
      session = await opts.readForDiagnostics();
    } catch {
      return json(503, { error: 'session_unavailable' });
    }
    if (!session) return json(401, { error: 'unauthenticated' });
    if (!session.diagAlias) return json(403, { error: 'alias_missing' });

    // 5. Raw streaming byte cap before parsing
    const declared = Number(req.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > ACTIVITY_MAX_BATCH_BYTES) {
      return json(413, { error: 'payload_too_large' });
    }
    const text = await readBoundedBody(req, ACTIVITY_MAX_BATCH_BYTES);
    if (text === null) return json(413, { error: 'payload_too_large' });

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return json(400, { error: 'invalid_json' });
    }

    // Incompatible schema version -> 422
    if (typeof raw === 'object' && raw !== null && 'v' in raw && (raw as { v?: unknown }).v !== ACTIVITY_CONTRACT_VERSION) {
      return json(422, { error: 'unsupported_schema_version' });
    }

    const parsed = ActivityBatchSchema.safeParse(raw);
    if (!parsed.success) {
      return json(400, { error: 'invalid_batch' });
    }
    const batch = parsed.data;

    // 6. Alias match check (detect stale tab / switched session)
    if (batch.sessionAlias !== session.diagAlias) {
      return json(409, { error: 'context_mismatch' });
    }

    // 7. Resolve verified server binding + policy
    const binding = await opts.resolveBinding(session);
    if (!binding) return json(403, { error: 'binding_unavailable' });

    const redis = opts.getRedis();
    const { killSwitch, stored } = await readValkeyActivityPolicy(redis, opts.environment, opts.surface);
    const effective = evaluateActivityPolicy({
      envMode: opts.envMode,
      killSwitch,
      stored,
      optIn: binding.optIn,
      hasAlias: true,
    });
    if (effective.mode === 'off') {
      return json(403, { error: effective.reason });
    }

    // 8. Atomic server-side rate limiting
    const rl = await checkActivityRateLimit(redis, appPrefix, binding.tenantId, binding.userId, batch.tab);
    if (!rl.allowed) {
      return json(429, { error: 'rate_limited' }, { 'retry-after': String(rl.retryAfterSec) });
    }

    // 9. Scrub secret shapes from all event details before forwarding
    const scrubbedEvents = batch.events.map((ev) => ({
      ...ev,
      detail: scrubSecretShape(ev.detail).value as Record<string, string | number | boolean | null>,
    }));

    const envelope: ActivityIngestEnvelope = {
      v: ACTIVITY_CONTRACT_VERSION,
      surface: opts.surface,
      environment: opts.environment,
      service: opts.service,
      nonce: randomUUID(),
      sentAtMs: Date.now(),
      binding: {
        tenantId: binding.tenantId,
        organizationId: binding.organizationId,
        idpOrgId: session.orgId,
        orgKind: session.orgKind,
        ...(session.partyId !== undefined ? { partyId: session.partyId } : {}),
        userId: binding.userId,
        sessionAlias: session.diagAlias,
        optIn: binding.optIn,
        mode: effective.mode,
      },
      webBuild: opts.webBuild,
      ingestRequestId: req.headers.get('x-request-id') ?? randomUUID(),
      batch: { ...batch, events: scrubbedEvents },
    };

    try {
      const upstream = await opts.transport.send(envelope);
      return json(upstream.status, upstream.body);
    } catch {
      return json(503, { error: 'ingest_unavailable' });
    }
  };
}
