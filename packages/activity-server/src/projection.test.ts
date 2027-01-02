import { ServiceFactSchema } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  classifyError,
  classifyServerError,
  parseReleaseManifest,
  projectClientErrorEvent,
  projectExceptionFact,
  projectReleaseMarker,
  readReleaseManifest,
  sanitizeServiceFact,
  type ServiceFactDraft,
} from './projection.js';

const SECRET = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop';
const UUID_USER = '11111111-1111-4111-8111-111111111111';
const UUID_TENANT = '22222222-2222-4222-8222-222222222222';
const UUID_ORG = '33333333-3333-4333-8333-333333333333';

function baseDraft(overrides: Partial<ServiceFactDraft> = {}): ServiceFactDraft {
  return {
    environment: 'production',
    service: 'workspace',
    build: 'v0.8.11',
    occurredAtMs: 1_700_000_000_000,
    scoped: true,
    tenantId: UUID_TENANT,
    organizationId: UUID_ORG,
    actorId: UUID_USER,
    kind: 'request',
    stage: 'response',
    result: 'success',
    detail: { method: 'GET', status: 200 },
    ...overrides,
  };
}

describe('error projection', () => {
  it('classifies missing Server Action errors without leaking message or action id', () => {
    const raw = new Error('Failed to find Server Action "deadbeef-action-id" for build A');
    expect(classifyServerError(raw)).toEqual({
      stage: 'action_missing',
      code: 'stale_deployment_action_missing',
    });
    const classified = classifyError(raw);
    expect(classified.stage).toBe('action_missing');
    expect(classified.code).toBe('stale_deployment_action_missing');
    expect(JSON.stringify(classified)).not.toContain('deadbeef');
    expect(JSON.stringify(classified)).not.toContain('Failed to find');
  });

  it('maps unsupported versions, chunk failures, hydration and generic exceptions to safe codes', () => {
    expect(classifyError(new Error('Failed to find Server Action "x"')).stage).toBe(
      'action_missing',
    );
    expect(classifyError(new Error('Unsupported Server Action version')).stage).toBe(
      'stale_suspected',
    );
    expect(classifyError(new Error('Loading chunk 42 failed')).stage).toBe('asset');
    expect(classifyError(new Error('Hydration failed because the server rendered HTML')).code).toBe(
      'hydration_mismatch',
    );
    const generic = classifyError(new TypeError(`boom ${SECRET}`));
    expect(generic.stage).toBe('exception');
    expect(generic.code).toBe('exception_type_error');
    expect(JSON.stringify(generic)).not.toContain('boom');
    expect(JSON.stringify(generic)).not.toContain(SECRET);
    expect(classifyServerError(new TypeError('boom')).stage).toBe('exception');
  });

  it('projects client error sources with only allow-listed stages and detail keys', () => {
    const cases = [
      ['global_error', 'exception'],
      ['unhandledrejection', 'rejection'],
      ['chunk_load', 'asset'],
      ['hydration', 'exception'],
      ['unsupported_version', 'stale_suspected'],
      ['rendered_fallback', 'boundary'],
      ['retry', 'recovered'],
      ['recovery', 'recovered'],
    ] as const;
    for (const [source, stage] of cases) {
      const event = projectClientErrorEvent({
        source,
        err: new Error(`private detail ${SECRET}`),
        unsupportedVersion: SECRET,
      });
      expect(event.kind).toBe('error');
      expect(event.stage).toBe(stage);
      const serialized = JSON.stringify(event);
      expect(serialized).not.toContain('private detail');
      expect(serialized).not.toContain(SECRET);
      for (const key of ['message', 'stack', 'name']) {
        expect(Object.keys(event.detail)).not.toContain(key);
      }
    }
  });

  it('projects exception facts and release markers without raw values', () => {
    const fact = projectExceptionFact({
      service: 'workspace',
      environment: 'production',
      build: 'v0.8.11',
      err: new Error(`database failed for ${SECRET}`),
      requestId: 'req-12345678',
      detail: { route: 'lead' },
    });
    expect(fact.kind).toBe('error');
    expect(JSON.stringify(fact)).not.toContain('database failed');
    expect(JSON.stringify(fact)).not.toContain(SECRET);
    const parsed = sanitizeServiceFact(fact);
    expect(ServiceFactSchema.safeParse(parsed.fact).success).toBe(true);

    const marker = projectReleaseMarker({
      service: 'portal',
      environment: 'production',
      build: 'v0.8.11',
      webBuild: 'v0.8.11',
      apiBuild: 'v0.8.11',
      workerBuild: 'v0.8.11',
      profile: 'production',
    });
    expect(marker.kind).toBe('page');
    expect(marker.stage).toBe('document');
    expect(marker.detail).toMatchObject({ marker: 'release', releaseMarker: true });
  });
});

describe('sanitizeServiceFact', () => {
  it('scrubs route, stage, build, identifiers and detail before queueing', () => {
    const sanitized = sanitizeServiceFact(
      baseDraft({
        environment: `production-${SECRET}`,
        build: SECRET,
        route: SECRET,
        stage: `response-${SECRET}`,
        requestId: SECRET,
        traceId: `token-${SECRET}`,
        spanId: SECRET,
        action: SECRET,
        tenantId: SECRET,
        detail: {
          method: 'POST',
          'lead.title': SECRET,
          note: SECRET,
          message: `raw failure ${SECRET}`,
          nested: { token: SECRET, safe: 'ok' },
        },
      }),
    );
    const serialized = JSON.stringify(sanitized.fact);
    expect(serialized).not.toContain(SECRET);
    expect(sanitized.fact.environment).toBe('[REDACTED-SECRET]');
    expect(sanitized.fact.build).toBe('[REDACTED-SECRET]');
    expect(sanitized.fact.route).toBe('[REDACTED-SECRET]');
    expect(sanitized.fact.stage).toBe('[REDACTED-SECRET]');
    expect(sanitized.fact.requestId).toBe('[REDACTED-SECRET]');
    expect(sanitized.fact.spanId).toBe('[REDACTED-SECRET]');
    expect(sanitized.fact.action).toBeUndefined();
    expect(sanitized.fact.tenantId).toBeUndefined();
    expect(sanitized.fact.scoped).toBe(false);
    expect(sanitized.fact.detail).not.toHaveProperty('message');
    expect(sanitized.fact.detail).not.toHaveProperty('note');
    expect(sanitized.fact.detail).not.toHaveProperty('nested');
    expect(sanitized.fact.detail).toMatchObject({
      method: 'POST',
      'lead.title': '[REDACTED-SECRET]',
    });
    expect(sanitized.scrubbed).toBeGreaterThan(0);
    expect(ServiceFactSchema.safeParse(sanitized.fact).success).toBe(true);
  });

  it('keeps a valid scoped fact and drops partial scoping', () => {
    const valid = sanitizeServiceFact(
      baseDraft({
        detail: {
          method: 'GET',
          'lead.title': 'safe business value',
          note: 'dropped arbitrary key',
          token: SECRET,
        },
      }),
    );
    expect(valid.fact.scoped).toBe(true);
    expect(valid.fact.tenantId).toBe(UUID_TENANT);
    expect(valid.fact.detail).toMatchObject({
      method: 'GET',
      'lead.title': 'safe business value',
    });
    expect(valid.fact.detail).not.toHaveProperty('note');
    expect(valid.fact.detail).not.toHaveProperty('token');
    expect(ServiceFactSchema.safeParse(valid.fact).success).toBe(true);

    const partial = sanitizeServiceFact(baseDraft({ tenantId: undefined }));
    expect(partial.fact.scoped).toBe(false);
    expect(partial.fact.organizationId).toBeUndefined();
    expect(partial.fact.actorId).toBeUndefined();
  });
});

describe('release manifest', () => {
  it('parses only bounded code fields and drops secret-shaped values', () => {
    expect(parseReleaseManifest(null)).toBeNull();
    expect(parseReleaseManifest({})).toBeNull();
    const manifest = parseReleaseManifest({
      build: 'v0.8.11+abc123',
      webBuild: 'v0.8.11+abc123',
      apiBuild: SECRET,
      workerBuild: 'bad build with spaces',
      profile: 'production',
      gitSha: 'abc123def456',
    });
    expect(manifest).toEqual({
      build: 'v0.8.11+abc123',
      webBuild: 'v0.8.11+abc123',
      profile: 'production',
      gitSha: 'abc123def456',
    });
    expect(readReleaseManifest('{not json')).toBeNull();
    expect(readReleaseManifest(JSON.stringify({ build: 'v1' }))).toEqual({ build: 'v1' });
  });
});
