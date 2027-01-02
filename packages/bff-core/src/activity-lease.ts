import type { ActivityPolicyResponse } from '@bos/contracts';
import type { ActivitySurface } from '@bos/contracts/constants';
import type { Redis } from 'ioredis';

import { evaluateActivityPolicy, readValkeyActivityPolicy } from './activity-policy';
import type { DiagnosticsSessionProjection } from './session-store';

export interface ActivityLeasePostOptions {
  surface: ActivitySurface;
  environment: string;
  webBuild: string;
  envMode: 'off' | 'structured' | 'synthetic';
  expectedOrigin: string;
  readForDiagnostics: () => Promise<DiagnosticsSessionProjection | null>;
  getRedis: () => Redis;
  resolveOptIn: (proj: DiagnosticsSessionProjection) => Promise<boolean>;
}

/**
 * Handles POST /telemetry/activity/lease on visible active tabs.
 * Never refreshes OIDC tokens, never slides session idle TTL, never writes presence.
 */
export function createActivityLeasePost(
  opts: ActivityLeasePostOptions,
): (req: Request) => Promise<Response> {
  return async function POST(req: Request): Promise<Response> {
    const origin = req.headers.get('origin');
    if (origin === null || origin !== opts.expectedOrigin) {
      return Response.json(
        { error: 'origin_forbidden' },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      );
    }
    if (opts.envMode === 'off') {
      const body: ActivityPolicyResponse = {
        mode: 'off',
        policy: 0,
        leaseUntilMs: 0,
        expiresAtMs: 0,
      };
      return Response.json(body, { status: 200, headers: { 'cache-control': 'no-store' } });
    }
    let session: DiagnosticsSessionProjection | null;
    try {
      session = await opts.readForDiagnostics();
    } catch {
      return Response.json({ error: 'session_unavailable' }, { status: 503 });
    }
    if (!session) return Response.json({ error: 'unauthenticated' }, { status: 401 });

    const optIn = await opts.resolveOptIn(session);
    const { killSwitch, stored } = await readValkeyActivityPolicy(
      opts.getRedis(),
      opts.environment,
      opts.surface,
    );
    const effective = evaluateActivityPolicy({
      envMode: opts.envMode,
      killSwitch,
      stored,
      optIn,
      hasAlias: Boolean(session.diagAlias),
    });

    const body: ActivityPolicyResponse = {
      mode: effective.mode,
      policy: effective.policy,
      leaseUntilMs: effective.leaseUntilMs,
      expiresAtMs: effective.expiresAtMs,
      ...(session.diagAlias ? { sessionAlias: session.diagAlias } : {}),
      build: opts.webBuild,
      optIn,
    };
    return Response.json(body, { status: 200, headers: { 'cache-control': 'no-store' } });
  };
}
