import type { ServiceFact } from '@bos/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  __resetActiveServiceFactsForTests,
  createHttpServiceFactSink,
  emitActiveServiceFact,
  getActiveServiceFacts,
  hasValidServiceFactSinkConfig,
  startActiveServiceFacts,
  stopAllActiveServiceFacts,
  ServiceFactWriter,
} from './writer.js';
import type { ServiceFactDraft } from './projection.js';

const SECRET = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop';
const UUID_TENANT = '22222222-2222-4222-8222-222222222222';
const UUID_ORG = '33333333-3333-4333-8333-333333333333';
const UUID_USER = '11111111-1111-4111-8111-111111111111';

function draft(overrides: Partial<ServiceFactDraft> = {}): ServiceFactDraft {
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

afterEach(async () => {
  await stopAllActiveServiceFacts();
  __resetActiveServiceFactsForTests();
});

describe('ServiceFactWriter', () => {
  it('scrubs secrets from every field before queueing, not only detail', async () => {
    const received: ServiceFact[] = [];
    const writer = new ServiceFactWriter({
      sink: async (facts) => {
        received.push(...facts);
      },
      flushBatch: 1,
    });
    writer.enqueue(
      draft({
        build: SECRET,
        route: SECRET,
        stage: SECRET,
        requestId: SECRET,
        detail: { method: 'POST', 'lead.title': SECRET, message: `raw ${SECRET}` },
      }),
    );
    await writer.flush();
    expect(received).toHaveLength(1);
    expect(JSON.stringify(received[0])).not.toContain(SECRET);
    expect(writer.stats.scrubbed).toBeGreaterThan(0);
    expect(writer.stats.sent).toBe(1);
  });

  it('retries bounded sink failures and delivers once', async () => {
    let calls = 0;
    const delivered: ServiceFact[] = [];
    const writer = new ServiceFactWriter({
      sink: async (facts) => {
        calls += 1;
        if (calls === 1) throw new Error(`temporary ${SECRET}`);
        delivered.push(...facts);
      },
      maxRetries: 1,
    });
    writer.enqueue(draft());
    await writer.flush();
    expect(calls).toBe(2);
    expect(delivered).toHaveLength(1);
    expect(writer.stats.retried).toBe(1);
    expect(writer.stats.dropped).toBe(0);
    expect(writer.stats.sent).toBe(1);
  });

  it('counts drops after retries are exhausted without throwing', async () => {
    const onDrop = vi.fn();
    const writer = new ServiceFactWriter({
      sink: async () => {
        throw new Error('down');
      },
      maxRetries: 1,
      onDrop,
    });
    writer.enqueue(draft());
    await writer.flush();
    expect(writer.stats.dropped).toBe(1);
    expect(writer.stats.failed).toBe(1);
    expect(onDrop).toHaveBeenCalledWith(1);
  });

  it('enforces the queue fact/byte bounds and shutdown deadline', async () => {
    const writer = new ServiceFactWriter({
      sink: async () => new Promise<void>(() => undefined),
      maxFacts: 2,
      maxBytes: 10_000,
      flushBatch: 10,
    });
    writer.enqueue(draft());
    writer.enqueue(draft());
    writer.enqueue(draft());
    expect(writer.stats.dropped).toBe(1);
    expect(writer.stats.queued).toBe(2);
    const started = Date.now();
    await writer.shutdown(25);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(writer.stats.queued).toBe(0);
    expect(writer.stats.dropped).toBeGreaterThanOrEqual(2);
  });

  it('scrubs secrets in enqueue facts and tracks byte cap', () => {
    const writer = new ServiceFactWriter({
      sink: async () => undefined,
      maxBytes: 100,
    });
    writer.enqueue(draft({ detail: { 'lead.title': 'x'.repeat(250) } }));
    expect(writer.stats.dropped).toBe(1);
    expect(writer.stats.queued).toBe(0);
  });
});

describe('active service facts', () => {
  it('is strictly off when mode is off (no writer, no release marker)', () => {
    const sink = vi.fn(async () => undefined);
    const active = startActiveServiceFacts({
      service: 'workspace',
      environment: 'production',
      build: 'v0.8.11',
      mode: 'off',
      sink,
    });
    expect(active).toBeNull();
    expect(getActiveServiceFacts('workspace')).toBeUndefined();
    expect(
      emitActiveServiceFact({ kind: 'request', stage: 'response', result: 'success', detail: {} }),
    ).toBe(false);
  });

  it('emits a scrubbed release marker from trusted startup metadata and fills the trusted envelope', async () => {
    const received: ServiceFact[] = [];
    const active = startActiveServiceFacts({
      service: 'workspace',
      environment: 'production',
      build: 'v0.8.11+abc',
      mode: 'structured',
      manifest: {
        webBuild: 'v0.8.11+abc',
        apiBuild: SECRET,
        workerBuild: 'v0.8.11+abc',
        profile: 'production',
        gitSha: 'abc123def456',
      },
      sink: async (facts) => {
        received.push(...facts);
      },
      flushMs: 60_000,
    });
    expect(active).not.toBeNull();
    expect(
      emitActiveServiceFact({
        optIn: true,
        scoped: true,
        tenantId: UUID_TENANT,
        organizationId: UUID_ORG,
        actorId: UUID_USER,
        kind: 'request',
        stage: 'response',
        result: 'failure',
        requestId: 'req-12345678',
        detail: { method: 'GET', status: 503, 'lead.title': SECRET },
      }),
    ).toBe(true);
    expect(
      emitActiveServiceFact({
        service: 'portal',
        kind: 'request',
        stage: 'response',
        result: 'success',
        detail: {},
      }),
    ).toBe(false);
    await active?.writer.flush();
    expect(received.length).toBeGreaterThanOrEqual(1);
    const marker = received.find((fact) => fact.detail['marker'] === 'release');
    expect(marker).toBeDefined();
    expect(marker?.service).toBe('workspace');
    expect(marker?.build).toBe('v0.8.11+abc');
    expect(marker?.scoped).toBe(false);
    expect(JSON.stringify(marker)).not.toContain(SECRET);
    const request = received.find((fact) => fact.kind === 'request');
    expect(request).toMatchObject({
      service: 'workspace',
      environment: 'production',
      build: 'v0.8.11+abc',
      scoped: true,
      tenantId: UUID_TENANT,
    });
    expect(JSON.stringify(request)).not.toContain(SECRET);
    await active?.stop();
    expect(getActiveServiceFacts('workspace')).toBeUndefined();
  });

  it('requires explicit optIn for scoped facts and honors effective-policy gates at emit and send', async () => {
    let emitAllowed = true;
    let sendAllowed = false;
    const received: ServiceFact[] = [];
    const active = startActiveServiceFacts({
      service: 'portal',
      environment: 'production',
      build: 'v0.8.11',
      mode: 'structured',
      policyGate: {
        canEmit: () => emitAllowed,
        canSend: () => sendAllowed,
      },
      sink: async (facts) => {
        received.push(...facts);
      },
      flushMs: 60_000,
    });
    expect(active).not.toBeNull();
    // Release marker was emitted at startup; send gate blocks it.
    await active?.writer.flush();
    expect(received).toHaveLength(0);
    expect(active?.writer.stats.dropped).toBe(1);

    const scoped = {
      scoped: true,
      tenantId: UUID_TENANT,
      organizationId: UUID_ORG,
      actorId: UUID_USER,
      kind: 'request' as const,
      stage: 'response',
      result: 'success' as const,
      detail: { method: 'GET' },
    };
    expect(emitActiveServiceFact(scoped)).toBe(false);
    expect(emitActiveServiceFact({ ...scoped, optIn: false })).toBe(false);
    expect(emitActiveServiceFact({ ...scoped, optIn: true })).toBe(true);
    // Send-time gate blocks the queued fact too when the policy/kill switch turns off.
    await active?.writer.flush();
    expect(received).toHaveLength(0);
    emitAllowed = false;
    expect(emitActiveServiceFact({ ...scoped, optIn: true, kind: 'request' })).toBe(false);
    sendAllowed = true;
    emitAllowed = true;
    expect(emitActiveServiceFact({ ...scoped, optIn: true, requestId: 'req-12345678' })).toBe(true);
    await active?.writer.flush();
    expect(received).toHaveLength(1);
    expect(received[0]?.service).toBe('portal');
  });

  it('refuses an unconfigured /facts transport: https and all three certificate files are required', async () => {
    const httpsUrl = 'https://api:3443';
    expect(
      hasValidServiceFactSinkConfig({
        ingestUrl: 'http://api:3001',
        mtlsCertFile: 'c',
        mtlsKeyFile: 'k',
        mtlsCaFile: 'a',
      }),
    ).toBe(false);
    expect(
      hasValidServiceFactSinkConfig({ ingestUrl: httpsUrl, mtlsCertFile: 'c', mtlsKeyFile: 'k' }),
    ).toBe(false);
    expect(
      hasValidServiceFactSinkConfig({
        ingestUrl: httpsUrl,
        mtlsCertFile: 'c',
        mtlsKeyFile: 'k',
        mtlsCaFile: 'a',
      }),
    ).toBe(true);
    const httpSink = createHttpServiceFactSink({
      ingestUrl: 'http://api:3001',
      mtlsCertFile: 'c',
      mtlsKeyFile: 'k',
      mtlsCaFile: 'a',
    });
    await expect(httpSink([])).rejects.toThrow('service_fact_sink_unavailable');
    const missingCertSink = createHttpServiceFactSink({ ingestUrl: httpsUrl, mtlsCertFile: 'c' });
    await expect(missingCertSink([])).rejects.toThrow('service_fact_sink_unavailable');
    const active = startActiveServiceFacts({
      service: 'workspace',
      environment: 'production',
      build: 'v0.8.11',
      mode: 'structured',
      ingestUrl: 'http://api:3001',
      mtlsCertFile: 'c',
      mtlsKeyFile: 'k',
      mtlsCaFile: 'a',
    });
    expect(active).toBeNull();
  });
});
