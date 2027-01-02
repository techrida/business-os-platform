import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetActiveServiceFactsForTests,
  startActiveServiceFacts,
  stopAllActiveServiceFacts,
  type ServiceFact,
} from '@bos/activity-server';

import { __resetEnvForTests } from './lib/env';

vi.mock('./lib/valkey-instance.server', () => ({ startValkeyInstanceWatch: vi.fn() }));

describe('register (server start)', () => {
  let exit: ReturnType<typeof vi.spyOn>;
  let errors: string[];
  beforeEach(() => {
    __resetEnvForTests();
    errors = [];
    vi.spyOn(console, 'error').mockImplementation(
      (line: unknown) => void errors.push(String(line)),
    );
    exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('NEXT_PHASE', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    __resetEnvForTests();
  });

  it('stops the server when the OIDC client secret is missing, naming the variable only', async () => {
    vi.stubEnv('OIDC_CLIENT_SECRET', '');
    vi.stubEnv('VALKEY_URL', 'redis://:s3cret-pass@valkey:6379');
    const { register } = await import('./instrumentation');
    await register();
    expect(exit).toHaveBeenCalledWith(1);
    expect(errors.join('\n')).toMatch(/OIDC_CLIENT_SECRET/);
    expect(errors.join('\n')).not.toContain('s3cret-pass');
  });

  it('does not read the env during next build', async () => {
    vi.stubEnv('NEXT_PHASE', 'phase-production-build');
    const { register } = await import('./instrumentation');
    await register();
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('onRequestError', () => {
  afterEach(async () => {
    await stopAllActiveServiceFacts();
    __resetActiveServiceFactsForTests();
  });

  it('emits a scrubbed missing-action fact through an active writer only', async () => {
    const facts: ServiceFact[] = [];
    const active = startActiveServiceFacts({
      service: 'workspace',
      environment: 'test',
      build: 'v0.8.11',
      mode: 'structured',
      emitReleaseMarker: false,
      flushMs: 60_000,
      sink: async (batch) => {
        facts.push(...batch);
      },
    });
    expect(active).not.toBeNull();
    const { onRequestError } = await import('./instrumentation');
    await onRequestError(
      new Error('Failed to find Server Action "secret-action-id" Bearer canary-secret'),
      {
        headers: { 'x-request-id': '0b6f1c52-3f43-4a52-9a52-5d1f8d3b7c11' },
        method: 'POST',
      },
    );
    await active?.writer.flush();
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      service: 'workspace',
      kind: 'error',
      stage: 'action_missing',
      result: 'failure',
      requestId: '0b6f1c52-3f43-4a52-9a52-5d1f8d3b7c11',
      detail: {
        classification: 'stale_deployment_action_missing',
        errorFamily: 'server_action_missing',
        trigger: 'next_request_error',
      },
    });
    const serialized = JSON.stringify(facts[0]);
    for (const canary of ['secret-action-id', 'Bearer', 'canary-secret', 'Failed to find']) {
      expect(serialized).not.toContain(canary);
    }
  });

  it('is a safe no-op without an active writer', async () => {
    const { onRequestError } = await import('./instrumentation');
    await expect(onRequestError(new Error('boom'), undefined)).resolves.toBeUndefined();
  });
});
