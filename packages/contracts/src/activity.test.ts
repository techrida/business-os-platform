import { describe, expect, it } from 'vitest';

import {
  ActivityBatchSchema,
  ActivityCodeSchema,
  ActivityDetailQuerySchema,
  ActivityDetailScalarSchema,
  ActivityDetailSchema,
  ActivityEventSchema,
  ActivityIngestEnvelopeSchema,
  ActivityPolicyResponseSchema,
  ActivityPolicyUpdateSchema,
  ActivityRouteSchema,
  ActivitySearchQuerySchema,
  ActivityUuidSchema,
  REDACTED_MARKER,
  ServiceFactSchema,
  isAllowedBusinessValue,
  looksLikeSecret,
  scrubSecretShape,
} from './activity.js';
import {
  ACTIVITY_MAX_BATCH_BYTES,
  ACTIVITY_SAFE_BUSINESS_FIELDS,
  type ActivityBusinessField,
} from './constants/activity.js';
import { matchActivityRoute } from './constants/activity-routes.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';
const UUID_5 = '55555555-5555-4555-8555-555555555555';

function fakeBearer(): string {
  return `Bearer ${['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3OCJ9', 'signaturehere'].join('.')}`;
}

function fakeApiKey(): string {
  return ['sk', 'live', 'abcdefghijklmnopqrstuvwx'].join('_');
}

function fakeGhToken(): string {
  return ['ghp', '1234567890abcdefghijklmnop'].join('_');
}

function fakePem(): string {
  return `${['-----BEGIN', 'RSA', 'PRIVATE', 'KEY-----'].join(' ')}\nabc`;
}

function longSafeText(length: number): string {
  return 'Acme Renewal '.repeat(Math.ceil(length / 13)).slice(0, length);
}

function validEvent(over: Record<string, unknown> = {}) {
  return {
    seq: 3,
    wallMs: 1_767_334_799_000,
    monoMs: 412.5,
    route: 'ws.leads.new',
    kind: 'form',
    stage: 'submit',
    action: UUID_5,
    source: 'pointer',
    detail: { field: 'lead.title', value: 'Acme Renewal' },
    ...over,
  };
}

function validBatch(over: Record<string, unknown> = {}) {
  return {
    v: 1,
    policy: 3,
    build: 'v0.8.11-test',
    sessionAlias: UUID_1,
    tab: UUID_2,
    doc: UUID_3,
    batch: UUID_4,
    sentMs: 1_767_334_800_000,
    lost: [{ reason: 'queue_overflow', first: 1, last: 2, count: 2 }],
    events: [validEvent()],
    ...over,
  };
}

function validEnvelope(over: Record<string, unknown> = {}) {
  return {
    v: 1,
    surface: 'workspace',
    environment: 'test',
    service: 'workspace',
    nonce: UUID_1,
    sentAtMs: 1_767_334_800_000,
    binding: {
      tenantId: UUID_1,
      organizationId: UUID_2,
      idpOrgId: 'org-1',
      orgKind: 'staff',
      userId: UUID_3,
      sessionAlias: UUID_4,
      optIn: true,
      mode: 'structured',
    },
    webBuild: 'web-1',
    ingestRequestId: 'req-1',
    batch: validBatch({ sessionAlias: UUID_4 }),
    ...over,
  };
}

const VALID_BUSINESS_VALUES: Record<ActivityBusinessField, string | number | boolean> = {
  'lead.title': 'Acme Renewal',
  'lead.companyName': 'Himalayan Corp',
  'lead.source': 'referral',
  'lead.stage': 'qualified',
  'opportunity.title': 'Solar Retrofit',
  'opportunity.stage': 'proposal',
  'quotation.number': 'Q-2027-0001',
  'quotation.status': 'sent',
  'quotation.amount': 250000,
  'quotation.currency': 'NPR',
  'invoice.number': 'INV-2027-0001',
  'invoice.status': 'issued',
  'invoice.amount': '12500.50',
  'invoice.dueDate': '2027-02-15',
  'project.name': 'Office Solar Retrofit',
  'project.status': 'active',
  'rfq.number': 'RFQ-2027-0001',
  'rfq.status': 'open',
  'receipt.number': 'GRN-2027-0001',
  'delivery.number': 'DEL-2027-0001',
  'form.field': 'lead.title',
  'form.errorCode': 'required',
};

describe('activity contracts v1', () => {
  it('accepts a valid batch with event and loss range', () => {
    const parsed = ActivityBatchSchema.safeParse(validBatch());
    expect(parsed.success).toBe(true);
  });

  it('rejects unknown extra fields, bad schema version, and oversized batches', () => {
    const badVersion = ActivityBatchSchema.safeParse(validBatch({ v: 2 }));
    expect(badVersion.success).toBe(false);

    const extraKey = ActivityEventSchema.safeParse(validEvent({ extra: 'forbidden' }));
    expect(extraKey.success).toBe(false);

    const events = Array.from({ length: 24 }, (_, idx) =>
      validEvent({
        seq: idx + 1,
        kind: 'form',
        stage: 'change',
        detail: {
          field: 'lead.title',
          value: longSafeText(128),
          before: longSafeText(128),
          after: longSafeText(128),
        },
      }),
    );
    const oversized = ActivityBatchSchema.safeParse(validBatch({ lost: [], events }));
    expect(new TextEncoder().encode(JSON.stringify({ events })).byteLength).toBeGreaterThan(
      ACTIVITY_MAX_BATCH_BYTES,
    );
    expect(oversized.success).toBe(false);
  });

  it('rejects arbitrary detail keys and nested or non-scalar detail payloads', () => {
    for (const detail of [
      { password: 'never-keep' },
      { title: 'Acme Solar' },
      { raw: 'anything' },
      { note: 'safe business value' },
      { field: 'lead.title', value: 'Acme', nested: { a: 1 } },
      { field: 'lead.title', value: ['Acme'] },
      { field: 'lead.title', value: null },
    ]) {
      expect(ActivityEventSchema.safeParse(validEvent({ detail })).success).toBe(false);
    }
    expect(ActivityDetailSchema.safeParse({ nested: { a: 1 } }).success).toBe(false);
    expect(ActivityDetailSchema.safeParse({ value: ['Acme'] }).success).toBe(false);
    expect(ActivityDetailSchema.safeParse({ raw: true }).success).toBe(false);
    expect(ActivityDetailScalarSchema.safeParse({ a: 1 }).success).toBe(false);
  });

  it('accepts only the bounded business field allowlist and their bounded typed values', () => {
    for (const field of ACTIVITY_SAFE_BUSINESS_FIELDS) {
      const value = VALID_BUSINESS_VALUES[field];
      expect(isAllowedBusinessValue(field, value)).toBe(true);
      expect(looksLikeSecret(String(value))).toBe(false);
      const event = ActivityEventSchema.safeParse(
        validEvent({
          kind: 'form',
          stage: 'change',
          detail: { field, value, before: value, after: value },
        }),
      );
      expect(event.success).toBe(true);
      const direct = ActivityEventSchema.safeParse(
        validEvent({ kind: 'form', stage: 'change', detail: { [field]: value } }),
      );
      expect(direct.success).toBe(true);
    }

    const rejected = [
      { field: 'lead.email', value: 'person@example.com' },
      { field: 'lead.password', value: 'never-keep' },
      { value: 'Acme Renewal' },
      { field: 'lead.title', value: longSafeText(257) },
      { field: 'lead.title', value: fakeBearer() },
      { field: 'lead.title', value: fakeApiKey() },
      { field: 'lead.title', value: fakeGhToken() },
      { field: 'lead.title', value: fakePem() },
      { field: 'quotation.amount', value: '12abc' },
      { field: 'quotation.amount', value: -1 },
      { field: 'invoice.dueDate', value: 'tomorrow' },
      { field: 'lead.stage', value: 'stage with space' },
      { 'lead.title': longSafeText(257) },
      { 'lead.title': fakeBearer() },
      { 'quotation.amount': '12abc' },
      { 'invoice.dueDate': 'tomorrow' },
      { 'lead.stage': 'stage with space' },
    ];
    for (const detail of rejected) {
      if (!('field' in detail) && !('value' in detail)) {
        expect(isAllowedBusinessValue(
          (Object.keys(detail)[0] ?? 'lead.title') as ActivityBusinessField,
          Object.values(detail)[0],
        )).toBe(false);
      }
      expect(ActivityDetailSchema.safeParse(detail).success).toBe(false);
      expect(
        ActivityEventSchema.safeParse(validEvent({ kind: 'form', stage: 'change', detail })).success,
      ).toBe(false);
    }
  });

  it('rejects arbitrary codes, unknown routes, mismatched stages, and per-kind detail facts', () => {
    expect(ActivityCodeSchema.safeParse('v0.8.11-test').success).toBe(true);
    expect(ActivityCodeSchema.safeParse('v0.8.11+abc123').success).toBe(true);
    expect(ActivityCodeSchema.safeParse(REDACTED_MARKER).success).toBe(true);
    for (const badCode of ['has space', '/leads/new', fakeBearer(), fakeApiKey(), 'x'.repeat(65)]) {
      expect(ActivityCodeSchema.safeParse(badCode).success).toBe(false);
    }

    expect(ActivityRouteSchema.safeParse('ws.leads.new').success).toBe(true);
    expect(ActivityRouteSchema.safeParse('unmapped').success).toBe(true);
    expect(ActivityRouteSchema.safeParse('service.unknown').success).toBe(true);
    for (const badRoute of ['/leads/new', 'ws.does.not.exist', 'ws.leads.abc-123', '']) {
      expect(ActivityRouteSchema.safeParse(badRoute).success).toBe(false);
      expect(ActivityEventSchema.safeParse(validEvent({ route: badRoute })).success).toBe(false);
    }

    expect(ActivityEventSchema.safeParse(validEvent({ stage: 'banana' })).success).toBe(false);
    expect(
      ActivityEventSchema.safeParse(validEvent({ kind: 'page', stage: 'submit', detail: {} })).success,
    ).toBe(false);
    expect(
      ActivityEventSchema.safeParse(validEvent({ kind: 'form', stage: 'submit', detail: { status: 200 } }))
        .success,
    ).toBe(false);
    expect(
      ActivityEventSchema.safeParse(
        validEvent({ kind: 'vital', stage: 'metric', detail: { metricValue: 1200 } }),
      ).success,
    ).toBe(false);
    expect(
      ActivityEventSchema.safeParse(
        validEvent({ kind: 'control', stage: 'activate', control: 'Bad Control' }),
      ).success,
    ).toBe(false);
    expect(
      ActivityEventSchema.safeParse(
        validEvent({ kind: 'control', stage: 'activate', control: fakeApiKey() }),
      ).success,
    ).toBe(false);
    expect(
      ActivityEventSchema.safeParse(validEvent({ kind: 'control', stage: 'activate', control: 'company.pick' }))
        .success,
    ).toBe(true);
  });

  it('accepts bounded vocabulary facts used by projections (release marker, errors, requests, vitals)', () => {
    const release = ActivityEventSchema.safeParse(
      validEvent({
        kind: 'page',
        stage: 'document',
        route: 'ws.root',
        detail: {
          marker: 'release',
          releaseMarker: true,
          webBuild: 'v0.8.11+abc123',
          apiBuild: 'v0.8.11',
          workerBuild: 'v0.8.11',
          profile: 'production',
          gitSha: 'abc123def456',
        },
      }),
    );
    expect(release.success).toBe(true);

    const error = ActivityEventSchema.safeParse(
      validEvent({
        kind: 'error',
        stage: 'action_missing',
        detail: {
          classification: 'stale_deployment_action_missing',
          errorFamily: 'server_action_missing',
          digest: '0123456789abcdef',
          fallbackRendered: false,
          retry: false,
          recovered: false,
          unsupportedVersion: 'v0-8-11',
          lineno: 12,
          colno: 7,
        },
      }),
    );
    expect(error.success).toBe(true);

    const recovered = ActivityEventSchema.safeParse(
      validEvent({
        kind: 'error',
        stage: 'recovered',
        detail: { classification: 'retry_attempted', retry: true, recovered: true },
      }),
    );
    expect(recovered.success).toBe(true);

    const request = ActivityEventSchema.safeParse(
      validEvent({
        kind: 'request',
        stage: 'response',
        detail: { method: 'POST', operation: 'leads.create', status: 201, retry: 0, committed: true },
      }),
    );
    expect(request.success).toBe(true);

    const vital = ActivityEventSchema.safeParse(
      validEvent({
        kind: 'vital',
        stage: 'metric',
        detail: { metric: 'LCP', unit: 'ms', metricValue: 1234.5 },
      }),
    );
    expect(vital.success).toBe(true);

    const file = ActivityEventSchema.safeParse(
      validEvent({
        kind: 'file',
        stage: 'upload',
        detail: { operation: 'upload', fileType: 'pdf', sizeBucket: '1mb_10mb', scanResult: 'clean', progress: 4 },
      }),
    );
    expect(file.success).toBe(true);

    const browserEmissions = [
      { kind: 'control', stage: 'blocked', detail: { reason: 'disabled' } },
      { kind: 'file', stage: 'upload', detail: { family: 'document', trigger: 'picker' } },
      { kind: 'page', stage: 'commit', detail: { search: true, changed: true, cleared: false } },
      { kind: 'result', stage: 'visible', detail: { visible: true } },
      { kind: 'form', stage: 'change', detail: { field: 'title', dirty: true } },
      { kind: 'validation', stage: 'invalid', detail: { field: 'title', rule: 'value_missing' } },
      { kind: 'form', stage: 'abandon', detail: { reason: 'navigated_away', dirty: true } },
      {
        kind: 'error',
        stage: 'action_missing',
        detail: { classification: 'stale_deployment_action_missing', lineno: 12, colno: 7 },
      },
      {
        kind: 'error',
        stage: 'rejection',
        detail: { classification: 'unhandled_rejection' },
      },
      {
        kind: 'result',
        stage: 'success',
        detail: { 'lead.title': 'Acme Renewal', record: UUID_5, duplicate: false },
      },
    ];
    for (const ev of browserEmissions) {
      expect(ActivityEventSchema.safeParse(validEvent(ev)).success).toBe(true);
    }
    expect(
      ActivityEventSchema.safeParse(
        validEvent({ kind: 'result', stage: 'success', detail: { record: 'not-a-uuid' } }),
      ).success,
    ).toBe(false);
  });

  it('scrubs secret keys and secret-shaped strings while keeping non-secret business fields', () => {
    const input = {
      lead: { title: 'Office Solar Retrofit', companyName: 'Himalayan Corp' },
      password: 'should-never-be-kept',
      nested: {
        authHeader: fakeBearer(),
        apiKey: fakeApiKey(),
        note: `token is ${fakeGhToken()}`,
        pem: fakePem(),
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

  it('enforces canonical UUID v4 for internal identifiers but not ZITADEL org ids', () => {
    expect(ActivityUuidSchema.safeParse(UUID_1).success).toBe(true);
    const badUuids = [
      '11111111-1111-1111-8111-111111111111', // v1
      '11111111-1111-7111-8111-111111111111', // v7
      '00000000-0000-0000-0000-000000000000', // nil
      '11111111-1111-4111-0111-111111111111', // invalid variant
      'not-a-uuid',
    ];
    for (const bad of badUuids) expect(ActivityUuidSchema.safeParse(bad).success).toBe(false);

    const envelope = validEnvelope();
    expect(ActivityIngestEnvelopeSchema.safeParse(envelope).success).toBe(true);
    const numericOrg = {
      ...envelope,
      binding: { ...(envelope.binding as Record<string, unknown>), idpOrgId: '123456789012345678' },
    };
    expect(ActivityIngestEnvelopeSchema.safeParse(numericOrg).success).toBe(true);
    for (const badOrgId of ['has space', fakeBearer(), 'x'.repeat(129)]) {
      expect(
        ActivityIngestEnvelopeSchema.safeParse({
          ...envelope,
          binding: { ...(envelope.binding as Record<string, unknown>), idpOrgId: badOrgId },
        }).success,
      ).toBe(false);
    }
    for (const field of ['tenantId', 'organizationId', 'userId', 'sessionAlias']) {
      expect(
        ActivityIngestEnvelopeSchema.safeParse({
          ...envelope,
          binding: {
            ...(envelope.binding as Record<string, unknown>),
            [field]: '11111111-1111-1111-8111-111111111111',
          },
        }).success,
      ).toBe(false);
    }
    expect(
      ActivityIngestEnvelopeSchema.safeParse({
        ...envelope,
        binding: { ...(envelope.binding as Record<string, unknown>), partyId: '11111111-1111-7111-8111-111111111111' },
      }).success,
    ).toBe(false);
  });

  it('validates off policies and bounded expiries consistently', () => {
    expect(
      ActivityPolicyResponseSchema.safeParse({
        mode: 'off',
        policy: 0,
        leaseUntilMs: 0,
        expiresAtMs: 0,
      }).success,
    ).toBe(true);
    expect(
      ActivityPolicyResponseSchema.safeParse({
        mode: 'off',
        policy: 3,
        leaseUntilMs: 0,
        expiresAtMs: 0,
      }).success,
    ).toBe(true);
    expect(
      ActivityPolicyResponseSchema.safeParse({
        mode: 'off',
        policy: 3,
        leaseUntilMs: 1,
        expiresAtMs: 0,
      }).success,
    ).toBe(false);
    expect(
      ActivityPolicyResponseSchema.safeParse({
        mode: 'off',
        policy: 0,
        leaseUntilMs: 0,
        expiresAtMs: 100,
      }).success,
    ).toBe(false);

    const now = 1_767_334_800_000;
    expect(
      ActivityPolicyResponseSchema.safeParse({
        mode: 'structured',
        policy: 1,
        leaseUntilMs: now + 60_000,
        expiresAtMs: now + 600_000,
      }).success,
    ).toBe(true);
    for (const bad of [
      { mode: 'structured', policy: 0, leaseUntilMs: now + 60_000, expiresAtMs: now + 600_000 },
      { mode: 'structured', policy: 1, leaseUntilMs: 0, expiresAtMs: now + 600_000 },
      { mode: 'structured', policy: 1, leaseUntilMs: now + 600_001, expiresAtMs: now + 600_000 },
    ]) {
      expect(ActivityPolicyResponseSchema.safeParse(bad).success).toBe(false);
    }

    const validUpdate = {
      environment: 'prod',
      surface: 'workspace',
      mode: 'structured',
      expiresAtMs: Date.parse('2027-01-10T00:00:00.000Z'),
    };
    expect(ActivityPolicyUpdateSchema.safeParse(validUpdate).success).toBe(true);
    expect(
      ActivityPolicyUpdateSchema.safeParse({ ...validUpdate, disabled: true, expiresAtMs: 0 }).success,
    ).toBe(true);
    for (const bad of [
      { ...validUpdate, expiresAtMs: 0 },
      { ...validUpdate, expiresAtMs: Date.parse('2027-02-01T00:00:00.000Z') },
      { ...validUpdate, environment: 'has space' },
      { ...validUpdate, extra: true },
    ]) {
      expect(ActivityPolicyUpdateSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('validates ServiceFactSchema, envelope, search, and detail queries strictly', () => {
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
        actorId: UUID_4,
        kind: 'request',
        stage: 'response',
        result: 'success',
        durationMs: 24,
        detail: { method: 'GET', status: 201 },
      }).success,
    ).toBe(true);

    const baseFact = {
      v: 1,
      sourceEventId: UUID_1,
      environment: 'prod',
      service: 'workspace',
      build: 'v0.8.11',
      occurredAtMs: 1_767_334_800_000,
      scoped: false,
      kind: 'page',
      stage: 'document',
      result: 'info',
      detail: { marker: 'release', releaseMarker: true, webBuild: 'v0.8.11' },
    };
    expect(ServiceFactSchema.safeParse(baseFact).success).toBe(true);
    expect(
      ServiceFactSchema.safeParse({
        ...baseFact,
        kind: 'error',
        stage: 'exception',
        result: 'failure',
        detail: { classification: 'exception_type_error', errorFamily: 'type_error', digest: '0123456789abcdef' },
      }).success,
    ).toBe(true);

    const badFacts = [
      { ...baseFact, detail: { note: 'raw' } },
      { ...baseFact, stage: 'submit' },
      { ...baseFact, sourceEventId: '11111111-1111-1111-8111-111111111111' },
      { ...baseFact, scoped: true },
      { ...baseFact, tenantId: UUID_2 },
      { ...baseFact, detail: { method: 'GET', status: 200 } },
      { ...baseFact, detail: { field: 'lead.title', value: fakeBearer() } },
      { ...baseFact, route: '/leads/new' },
    ];
    for (const bad of badFacts) expect(ServiceFactSchema.safeParse(bad).success).toBe(false);

    const envelope = validEnvelope();
    expect(ActivityIngestEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(
      ActivityIngestEnvelopeSchema.safeParse({ ...envelope, extra: 'forbidden' }).success,
    ).toBe(false);
    expect(
      ActivityIngestEnvelopeSchema.safeParse({ ...envelope, service: 'has space' }).success,
    ).toBe(false);
    expect(
      ActivityIngestEnvelopeSchema.safeParse({ ...envelope, ingestRequestId: fakeApiKey() }).success,
    ).toBe(false);
    expect(
      ActivityIngestEnvelopeSchema.safeParse({
        ...envelope,
        batch: validBatch({ events: [validEvent({ route: '/leads/new' })] }),
      }).success,
    ).toBe(false);

    expect(ActivitySearchQuerySchema.safeParse({ fromMs: 200, toMs: 100 }).success).toBe(false);
    expect(
      ActivitySearchQuerySchema.safeParse({
        fromMs: 100,
        toMs: 200,
        route: 'portal.invoices',
        cursor: '2027-01-05T00:00:00.000Z|11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(true);
    expect(
      ActivitySearchQuerySchema.safeParse({ fromMs: 100, toMs: 200, route: '/leads/new' }).success,
    ).toBe(false);
    expect(
      ActivitySearchQuerySchema.safeParse({
        fromMs: 100,
        toMs: 200,
        cursor: 'bad cursor with spaces',
      }).success,
    ).toBe(false);
    expect(
      ActivitySearchQuerySchema.safeParse({
        fromMs: 100,
        toMs: 200,
        actorId: '11111111-1111-1111-8111-111111111111',
      }).success,
    ).toBe(false);
    expect(ActivityDetailQuerySchema.safeParse({ eventId: UUID_1, receivedDay: '2027-01-02' }).success).toBe(
      true,
    );
    expect(ActivityDetailQuerySchema.safeParse({ eventId: UUID_1, receivedDay: '2028-02-29' }).success).toBe(
      true,
    );
    for (const badDay of ['2027-99-99', '2027-02-29', '2027-00-10', '2027-04-31']) {
      expect(ActivityDetailQuerySchema.safeParse({ eventId: UUID_1, receivedDay: badDay }).success).toBe(
        false,
      );
    }
    expect(
      ActivityDetailQuerySchema.safeParse({
        eventId: '11111111-1111-1111-8111-111111111111',
        receivedDay: '2027-01-02',
      }).success,
    ).toBe(false);
  });
});
