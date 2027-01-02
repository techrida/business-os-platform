import { describe, expect, it } from 'vitest';

import {
  ActivityBatchSchema,
  ActivityEventSchema,
  ActivitySearchQuerySchema,
  REDACTED_MARKER,
  ServiceFactSchema,
  scrubSecretShape,
} from './activity.js';
import { ACTIVITY_MAX_BATCH_BYTES } from './constants/activity.js';
import { matchActivityRoute } from './constants/activity-routes.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';
const UUID_5 = '55555555-5555-4555-8555-555555555555';

describe('activity contracts v1', () => {
  it('accepts a valid batch with event and loss range', () => {
    const parsed = ActivityBatchSchema.safeParse({
      v: 1,
      policy: 3,
      build: 'v0.8.11-test',
      sessionAlias: UUID_1,
      tab: UUID_2,
      doc: UUID_3,
      batch: UUID_4,
      sentMs: 1_767_334_800_000,
      lost: [{ reason: 'queue_overflow', first: 1, last: 2, count: 2 }],
      events: [
        {
          seq: 3,
          wallMs: 1_767_334_799_000,
          monoMs: 412.5,
          route: 'ws.leads.new',
          kind: 'form',
          stage: 'submit',
          action: UUID_5,
          source: 'pointer',
          detail: { field: 'lead.title', value: 'Acme Renewal' },
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects unknown extra fields, bad schema version, and oversized batches', () => {
    const badVersion = ActivityBatchSchema.safeParse({
      v: 2,
      policy: 1,
      build: 'b1',
      sessionAlias: UUID_1,
      tab: UUID_2,
      doc: UUID_3,
      batch: UUID_4,
      sentMs: 100,
      lost: [],
      events: [
        {
          seq: 1,
          wallMs: 100,
          monoMs: 1,
          route: 'ws.root',
          kind: 'page',
          stage: 'ready',
          detail: {},
        },
      ],
    });
    expect(badVersion.success).toBe(false);

    const extraKey = ActivityEventSchema.safeParse({
      seq: 1,
      wallMs: 100,
      monoMs: 1,
      route: 'ws.root',
      kind: 'page',
      stage: 'ready',
      extra: 'forbidden',
      detail: {},
    });
    expect(extraKey.success).toBe(false);

    // Build an oversized batch > 12,288 bytes
    const events = Array.from({ length: 24 }, (_, idx) => ({
      seq: idx + 1,
      wallMs: 100 + idx,
      monoMs: idx,
      route: 'ws.leads.new',
      kind: 'form' as const,
      stage: 'change',
      detail: {
        a: 'x'.repeat(200),
        b: 'y'.repeat(200),
        c: 'z'.repeat(200),
      },
    }));
    const oversized = ActivityBatchSchema.safeParse({
      v: 1,
      policy: 1,
      build: 'b1',
      sessionAlias: UUID_1,
      tab: UUID_2,
      doc: UUID_3,
      batch: UUID_4,
      sentMs: 100,
      lost: [],
      events,
    });
    expect(JSON.stringify({ events }).length).toBeGreaterThan(ACTIVITY_MAX_BATCH_BYTES);
    expect(oversized.success).toBe(false);
  });

  it('scrubs secret keys and secret-shaped strings while keeping non-secret business fields', () => {
    // Construct synthetic canary shapes dynamically so push protection/gitleaks do not flag fixtures.
    const fakeBearer = `Bearer ${['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3OCJ9', 'signaturehere'].join('.')}`;
    const fakeApiKey = ['sk', 'live', 'abcdefghijklmnopqrstuvwx'].join('_');
    const fakeGhToken = ['ghp', '1234567890abcdefghijklmnop'].join('_');
    const fakePem = `${['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ')}\nabc`;
    const input = {
      lead: { title: 'Office Solar Retrofit', companyName: 'Himalayan Corp' },
      password: 'should-never-be-kept',
      nested: {
        authHeader: fakeBearer,
        apiKey: fakeApiKey,
        note: `token is ${fakeGhToken}`,
        pem: fakePem,
        amount: 250000,
      },
    };
    const { value, scrubbedCount } = scrubSecretShape(input);
    const out = value as typeof input;
    expect(out.lead.title).toBe('Office Solar Retrofit');
    expect(out.lead.companyName).toBe('Himalayan Corp');
    expect(out.nested.amount).toBe(250000);
    expect(out.password).toBe(REDACTED_MARKER);
    expect(out.nested.authHeader).toBe(REDACTED_MARKER);
    expect(out.nested.apiKey).toBe(REDACTED_MARKER);
    expect(out.nested.note).toBe(REDACTED_MARKER);
    expect(out.nested.pem).toBe(REDACTED_MARKER);
    expect(scrubbedCount).toBeGreaterThanOrEqual(4);
  });

  it('maps known routes with static priority and drops excluded surfaces', () => {
    expect(matchActivityRoute('workspace', '/leads/new')).toBe('ws.leads.new');
    expect(matchActivityRoute('workspace', '/leads/abc-123?tab=notes#top')).toBe('ws.leads.id');
    expect(matchActivityRoute('workspace', '/auth/login')).toBeNull();
    expect(matchActivityRoute('workspace', '/settings/diagnostics')).toBeNull();
    expect(matchActivityRoute('portal', '/invoices')).toBe('pt.invoices');
    expect(matchActivityRoute('portal', '/vendor/rfqs/rfq-1')).toBe('pt.vendor.rfqs.id');
    expect(matchActivityRoute('portal', '/no-access')).toBeNull();
    expect(matchActivityRoute('workspace', '/nonexistent/path/xyz')).toBeNull();
  });

  it('validates ServiceFactSchema and ActivitySearchQuerySchema', () => {
    expect(
      ServiceFactSchema.safeParse({
        v: 1,
        sourceEventId: UUID_1,
        environment: 'prod',
        service: 'api',
        build: 'v0.8.11',
        occurredAtMs: 1_767_334_800_000,
        scoped: true,
        tenantId: UUID_2,
        organizationId: UUID_3,
        kind: 'request',
        stage: 'response',
        result: 'success',
        durationMs: 24,
        detail: { status: 201 },
      }).success,
    ).toBe(true);

    expect(
      ActivitySearchQuerySchema.safeParse({ fromMs: 200, toMs: 100 }).success,
    ).toBe(false);
  });
});
