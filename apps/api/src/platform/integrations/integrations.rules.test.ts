// Pure helpers of the adapter frame (unit X-S06). Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/integrations/integrations.rules.test.ts
import { describe, expect, it } from 'vitest';

import {
  backoffMinutes,
  type CallRow,
  type ConnectionRow,
  redact,
  secretStringsOf,
  summarize,
  toCallDto,
  toConnectionDto,
} from './integrations.rules';

const T0 = new Date('2026-12-06T10:00:00.000Z');

const connection = (over: Partial<ConnectionRow> = {}): ConnectionRow => ({
  id: 'c1',
  tenantId: 't1',
  organizationId: 'o1',
  adapterKey: 'echo',
  name: 'Bank',
  config: { failTest: false },
  credentialsCiphertext: Buffer.from('sealed-bytes'),
  status: 'active',
  consecutiveFailures: 0,
  lastOkAt: null,
  lastError: null,
  syncCursor: null,
  createdBy: 'u1',
  version: 1,
  createdAt: T0,
  updatedAt: T0,
  ...over,
});

const call = (over: Partial<CallRow> = {}): CallRow => ({
  id: 'k1',
  tenantId: 't1',
  organizationId: 'o1',
  connectionId: 'c1',
  direction: 'out',
  operation: 'echo',
  idempotencyKey: 'key',
  status: 'queued',
  attempts: 0,
  maxAttempts: 5,
  nextAttemptAt: T0,
  claimedAt: null,
  inputCiphertext: Buffer.from('x'),
  requestSummary: { keys: ['a'] },
  responseSummary: null,
  externalRef: null,
  error: null,
  createdAt: T0,
  finishedAt: null,
  ...over,
});

describe('integrations rules', () => {
  it('P1 summarize keeps keys only', () => {
    expect(summarize({ b: 1, a: 'x' })).toEqual({ keys: ['a', 'b'] });
    expect(summarize([1])).toEqual({ type: 'array' });
    expect(summarize(null)).toEqual({ type: 'null' });
    expect(summarize('text')).toEqual({ type: 'string' });
  });

  it('P2 redact removes every credential string and cuts to 2 KiB', () => {
    const secret = 'echo-secret-value-1234567890';
    const text = `first ${secret} then ${secret} ` + 'y'.repeat(3000);
    const out = redact(text, [secret, 'abc']);
    expect(out).not.toContain(secret);
    expect(out.split('[redacted]')).toHaveLength(3);
    expect(out).toHaveLength(2048);
    // A secret shorter than 4 characters is left alone (it would blank common words).
    expect(redact('abc abc', ['abc'])).toBe('abc abc');
  });

  it('P3 secretStringsOf walks nested values', () => {
    expect(secretStringsOf({ a: 'x1', b: { c: ['y2'] } })).toEqual(['x1', 'y2']);
    expect(secretStringsOf(null)).toEqual([]);
  });

  it('P4 back-off follows the email timings', () => {
    expect([1, 2, 3, 4, 5, 6].map(backoffMinutes)).toEqual([1, 5, 10, 20, 24, 24]);
  });

  it('P5 toConnectionDto never exposes credentials', () => {
    const dto = toConnectionDto(connection());
    expect(dto.hasCredentials).toBe(true);
    for (const value of Object.values(dto)) {
      expect(Buffer.isBuffer(value)).toBe(false);
      expect(JSON.stringify(value ?? null)).not.toContain('sealed-bytes');
    }
    expect(dto).toEqual({
      id: 'c1',
      adapterKey: 'echo',
      name: 'Bank',
      config: { failTest: false },
      hasCredentials: true,
      status: 'active',
      consecutiveFailures: 0,
      lastOkAt: null,
      lastError: null,
      version: 1,
      createdAt: T0.toISOString(),
      updatedAt: T0.toISOString(),
    });
    expect(toConnectionDto(connection({ credentialsCiphertext: null })).hasCredentials).toBe(false);
  });

  it('P6 toCallDto shows the next attempt only while waiting', () => {
    expect(toCallDto(call()).nextAttemptAt).toBe(T0.toISOString());
    expect(toCallDto(call({ status: 'running' })).nextAttemptAt).toBe(T0.toISOString());
    expect(toCallDto(call({ status: 'dead', finishedAt: T0 })).nextAttemptAt).toBeNull();
    expect(toCallDto(call({ status: 'succeeded' })).nextAttemptAt).toBeNull();
    expect(toCallDto(call())).not.toHaveProperty('inputCiphertext');
  });
});
