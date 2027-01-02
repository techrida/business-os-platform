import type { ActivityIngestEnvelope } from '@bos/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createActivityPost } from './activity-forward';
import type { DiagnosticsSessionProjection } from './session-store';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';

const PROJECTION: DiagnosticsSessionProjection = {
  sub: 'sub-1',
  orgId: 'org-1',
  orgKind: 'staff',
  roles: ['founder'],
  diagAlias: UUID_1,
  createdAt: 1_767_334_000,
  lastSeenAt: 1_767_334_000,
  accessExp: 1_767_334_001, // intentionally expired access token (>901 s ago) to prove no JWT dependency
};

const VALID_BATCH = {
  v: 1,
  policy: 2,
  build: 'v0.8.11',
  sessionAlias: UUID_1,
  tab: UUID_2,
  doc: UUID_3,
  batch: UUID_4,
  sentMs: 1_767_334_800_000,
  lost: [],
  events: [
    {
      seq: 1,
      wallMs: 1_767_334_800_000,
      monoMs: 10,
      route: 'ws.leads.new',
      kind: 'form',
      stage: 'submit',
      detail: { field: 'lead.title', value: 'Acme Solar' },
    },
  ],
};

function makeFakeRedis(evalResult: [number, number] = [1, 0]) {
  return {
    mget: vi.fn(async () => [
      null,
      JSON.stringify({ mode: 'structured', policy: 2, expiresAtMs: Date.now() + 600_000 }),
    ]),
    eval: vi.fn(async () => evalResult),
  } as unknown as import('ioredis').Redis;
}

function makeReq(body: unknown, headers: Record<string, string> = {}) {
  return new Request('https://app.localhost/telemetry/activity', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://app.localhost',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('createActivityPost', () => {
  it('enforces origin, encoding, media type, envMode, auth, size, version, alias, and rate limit', async () => {
    const send = vi.fn<
      (envelope: ActivityIngestEnvelope) => Promise<{ status: number; body: Record<string, unknown> }>
    >(async () => ({ status: 200, body: { batch: UUID_4, accepted: 1 } }));
    const handler = createActivityPost({
      surface: 'workspace',
      environment: 'prod',
      service: 'workspace',
      webBuild: 'v0.8.11',
      envMode: 'structured',
      expectedOrigin: 'https://app.localhost',
      readForDiagnostics: async () => PROJECTION,
      getRedis: () => makeFakeRedis(),
      resolveBinding: async () => ({
        tenantId: UUID_1,
        organizationId: UUID_2,
        userId: UUID_3,
        optIn: true,
      }),
      transport: { send },
    });

    expect((await handler(makeReq(VALID_BATCH, { origin: 'https://evil.example' }))).status).toBe(
      403,
    );
    // Browsers always send Origin on a same-origin POST; a missing header is refused too.
    const noOrigin = makeReq(VALID_BATCH, { origin: '' });
    noOrigin.headers.delete('origin');
    expect((await handler(noOrigin)).status).toBe(403);
    expect((await handler(makeReq(VALID_BATCH, { 'content-encoding': 'gzip' }))).status).toBe(415);
    expect((await handler(makeReq(VALID_BATCH, { 'content-type': 'text/plain' }))).status).toBe(415);
    expect((await handler(makeReq('x'.repeat(12_289)))).status).toBe(413);
    expect((await handler(makeReq({ ...VALID_BATCH, v: 99 }))).status).toBe(422);
    expect((await handler(makeReq({ ...VALID_BATCH, sessionAlias: UUID_2 }))).status).toBe(409);
    expect(
      (
        await handler(
          makeReq({
            ...VALID_BATCH,
            events: [
              {
                ...VALID_BATCH.events[0],
                detail: { field: 'lead.title', value: 'Bearer secret-token-value-123456' },
              },
            ],
          }),
        )
      ).status,
    ).toBe(400);

    const ok = await handler(makeReq(VALID_BATCH));
    expect(ok.status).toBe(200);
    expect(send).toHaveBeenCalledOnce();
    const sentEnvelope = send.mock.calls[0]![0];
    expect(sentEnvelope.batch.events[0]!.detail.value).toBe('Acme Solar');
  });

  it('returns 429 with Retry-After when atomic rate limit denies', async () => {
    const handler = createActivityPost({
      surface: 'workspace',
      environment: 'prod',
      service: 'workspace',
      webBuild: 'v0.8.11',
      envMode: 'structured',
      expectedOrigin: 'https://app.localhost',
      readForDiagnostics: async () => PROJECTION,
      getRedis: () => makeFakeRedis([0, 12]),
      resolveBinding: async () => ({
        tenantId: UUID_1,
        organizationId: UUID_2,
        userId: UUID_3,
        optIn: true,
      }),
      transport: { send: vi.fn() },
    });
    const res = await handler(makeReq(VALID_BATCH));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('12');
  });

  it('short-circuits with 403 when envMode is off and 401 when unauthenticated', async () => {
    const offHandler = createActivityPost({
      surface: 'workspace',
      environment: 'prod',
      service: 'workspace',
      webBuild: 'v0.8.11',
      envMode: 'off',
      expectedOrigin: 'https://app.localhost',
      readForDiagnostics: vi.fn(),
      getRedis: () => makeFakeRedis(),
      resolveBinding: vi.fn(),
      transport: { send: vi.fn() },
    });
    expect((await offHandler(makeReq(VALID_BATCH))).status).toBe(403);

    const unauthHandler = createActivityPost({
      surface: 'workspace',
      environment: 'prod',
      service: 'workspace',
      webBuild: 'v0.8.11',
      envMode: 'structured',
      expectedOrigin: 'https://app.localhost',
      readForDiagnostics: async () => null,
      getRedis: () => makeFakeRedis(),
      resolveBinding: vi.fn(),
      transport: { send: vi.fn() },
    });
    expect((await unauthHandler(makeReq(VALID_BATCH))).status).toBe(401);
  });
});
