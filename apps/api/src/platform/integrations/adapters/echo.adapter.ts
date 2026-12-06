// The echo adapter: proves the frame end to end with no outside system. Its operation returns its input or fails
// when asked (tests drive retry, dead and redaction with `fail` and `message`); its inbound messages are signed with
// an HMAC-SHA256 of `<id byte length>:<message id>.<raw body>`, so the id the replay check keys on is signed too and
// no other id/body pair yields the same bytes.
import { createHmac, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import { AdapterPermanentError, AdapterRetryableError, type IntegrationAdapter } from '../adapter';

export const ECHO_SIGNATURE_HEADER = 'x-echo-signature';
export const ECHO_MESSAGE_ID_HEADER = 'x-echo-message-id';

const EchoInput = z.record(z.string(), z.unknown());

export const echoAdapter: IntegrationAdapter = {
  key: 'echo',
  configSchema: z.strictObject({ failTest: z.boolean().optional() }),
  credentialSchema: z.strictObject({ secret: z.string().min(16).max(200) }),
  operations: {
    echo: {
      input: EchoInput,
      output: EchoInput,
      run: (_ctx, raw) => {
        const input = raw as z.infer<typeof EchoInput>;
        const said = typeof input.message === 'string' ? input.message : '';
        if (input.fail === 'retryable') {
          return Promise.reject(new AdapterRetryableError('echo was asked to fail: ' + said));
        }
        if (input.fail === 'permanent') {
          return Promise.reject(new AdapterPermanentError('echo was asked to fail: ' + said));
        }
        return Promise.resolve(
          typeof input.ref === 'string'
            ? { output: input, externalRef: input.ref }
            : { output: input },
        );
      },
    },
  },
  inbound: {
    verify: (request, credentials) => {
      const { secret } = credentials as { secret: string };
      const given = request.headers[ECHO_SIGNATURE_HEADER];
      const id = request.headers[ECHO_MESSAGE_ID_HEADER];
      if (given === undefined || id === undefined) return Promise.resolve(null);
      const expected = Buffer.from(
        createHmac('sha256', secret)
          .update(`${Buffer.byteLength(id)}:${id}.`)
          .update(request.rawBody)
          .digest('hex'),
      );
      const actual = Buffer.from(given);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        return Promise.resolve(null);
      }
      try {
        return Promise.resolve({
          id,
          body: JSON.parse(request.rawBody.toString('utf8')) as unknown,
        });
      } catch {
        return Promise.resolve(null);
      }
    },
    handle: () => Promise.resolve(),
  },
  test: (ctx) =>
    (ctx.config as { failTest?: boolean }).failTest === true
      ? Promise.reject(new Error('echo test was asked to fail'))
      : Promise.resolve(),
};
