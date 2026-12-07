// The echo adapter (unit X-S06). Run with:
//   pnpm --filter @bos/api exec vitest run src/platform/integrations/adapters/echo.adapter.test.ts
import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { type AdapterContext, AdapterPermanentError, AdapterRetryableError } from '../adapter';
import { ECHO_MESSAGE_ID_HEADER, ECHO_SIGNATURE_HEADER, echoAdapter } from './echo.adapter';

const SECRET = 'echo-secret-value-1234567890';

const ctx: AdapterContext = {
  tenantId: 't',
  organizationId: 'o',
  connectionId: 'c',
  callId: 'k',
  config: {},
  credentials: { secret: SECRET },
  correlationId: 'corr',
  fetch: () => Promise.reject(new Error('no network in echo')),
};

const run = (input: Record<string, unknown>) => echoAdapter.operations.echo!.run(ctx, input);

describe('echoAdapter', () => {
  it('E1 echo returns its input and fails when asked', async () => {
    await expect(run({ a: 1, ref: 'r1' })).resolves.toEqual({
      output: { a: 1, ref: 'r1' },
      externalRef: 'r1',
    });
    await expect(run({ fail: 'retryable', message: 'm' })).rejects.toBeInstanceOf(
      AdapterRetryableError,
    );
    await expect(run({ fail: 'permanent', message: 'm' })).rejects.toThrow(
      new AdapterPermanentError('echo was asked to fail: m'),
    );
    await expect(run({ fail: 'permanent' })).rejects.toBeInstanceOf(AdapterPermanentError);
    await expect(echoAdapter.test({ ...ctx, config: { failTest: true } })).rejects.toThrow(
      'echo test was asked to fail',
    );
    await expect(echoAdapter.test(ctx)).resolves.toBeUndefined();
  });

  it('E2 echo verifies the HMAC of the message id and the raw body', async () => {
    const verify = echoAdapter.inbound!.verify;
    const rawBody = Buffer.from('{"x":1}');
    const sign = (id: string, body: Buffer) =>
      createHmac('sha256', SECRET)
        .update(`${Buffer.byteLength(id)}:${id}.`)
        .update(body)
        .digest('hex');
    const signature = sign('m1', rawBody);
    const headers = { [ECHO_SIGNATURE_HEADER]: signature, [ECHO_MESSAGE_ID_HEADER]: 'm1' };
    await expect(verify({ headers, rawBody }, { secret: SECRET })).resolves.toEqual({
      id: 'm1',
      body: { x: 1 },
    });
    await expect(
      verify({ headers, rawBody: Buffer.from('{"x":2}') }, { secret: SECRET }),
    ).resolves.toBeNull();
    await expect(
      verify({ headers: { [ECHO_SIGNATURE_HEADER]: signature }, rawBody }, { secret: SECRET }),
    ).resolves.toBeNull();
    // The id is signed: the same body and signature under another id is refused (L3 review).
    await expect(
      verify(
        { headers: { ...headers, [ECHO_MESSAGE_ID_HEADER]: 'm2' }, rawBody },
        { secret: SECRET },
      ),
    ).resolves.toBeNull();
    await expect(
      verify(
        { headers: { ...headers, [ECHO_SIGNATURE_HEADER]: 'ab' }, rawBody },
        { secret: SECRET },
      ),
    ).resolves.toBeNull();
    // Framing: id "a.1" with body "2" must not verify as id "a" with body "1.2" (L3 re-review).
    const framed = {
      [ECHO_SIGNATURE_HEADER]: sign('a.1', Buffer.from('2')),
      [ECHO_MESSAGE_ID_HEADER]: 'a',
    };
    await expect(
      verify({ headers: framed, rawBody: Buffer.from('1.2') }, { secret: SECRET }),
    ).resolves.toBeNull();
  });
});
