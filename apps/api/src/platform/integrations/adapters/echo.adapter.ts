// The echo adapter: proves the frame end to end with no outside system. Its operation returns its input or fails
// when asked; its inbound messages are signed with an HMAC of the raw body.
import { z } from 'zod';

import type { IntegrationAdapter } from '../adapter';

export const ECHO_SIGNATURE_HEADER = 'x-echo-signature';
export const ECHO_MESSAGE_ID_HEADER = 'x-echo-message-id';

const notImplemented = (): never => {
  throw new Error('not implemented');
};

export const echoAdapter: IntegrationAdapter = {
  key: 'echo',
  configSchema: z.strictObject({ failTest: z.boolean().optional() }),
  credentialSchema: z.strictObject({ secret: z.string().min(16).max(200) }),
  operations: {
    echo: {
      input: z.record(z.string(), z.unknown()),
      output: z.record(z.string(), z.unknown()),
      run: () => Promise.resolve(notImplemented()),
    },
  },
  inbound: {
    verify: () => Promise.resolve(notImplemented()),
    handle: () => Promise.resolve(notImplemented()),
  },
  test: () => Promise.resolve(notImplemented()),
};
