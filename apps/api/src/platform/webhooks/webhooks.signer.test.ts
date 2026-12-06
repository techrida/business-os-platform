// The webhook signature (unit X-S04): a fixed test vector, and the receiver check refusing tampering.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/webhooks/webhooks.signer.test.ts
import { describe, expect, it } from 'vitest';

import { signWebhookBody, verifyWebhookSignature } from './webhooks.signer';

const SECRET = '0123456789abcdef'.repeat(4);
const T = 1767225600;
const BODY = '{"id":"00000000-0000-4000-8000-000000000001","type":"approval.decided"}';
const HEX = 'ab42359b284ab42f47e93228f7b02ae8c1e2db51d89e9a808135a8fff0cdd270';

describe('webhook signature', () => {
  it('G1 matches the fixed test vector', () => {
    expect(signWebhookBody(SECRET, T, BODY)).toBe(`t=${T},v1=${HEX}`);
  });

  it('G2 the receiver accepts its own signature within five minutes', () => {
    const h = signWebhookBody(SECRET, T, BODY);
    expect(verifyWebhookSignature(SECRET, h, BODY, T)).toBe(true);
    expect(verifyWebhookSignature(SECRET, h, BODY, T + 300)).toBe(true);
  });

  it.each([
    ['a clock 301 s later', SECRET, `t=${T},v1=${HEX}`, BODY, T + 301],
    ['a clock 301 s earlier', SECRET, `t=${T},v1=${HEX}`, BODY, T - 301],
    ['another secret', 'f'.repeat(64), `t=${T},v1=${HEX}`, BODY, T],
    [
      'a changed body',
      SECRET,
      `t=${T},v1=${HEX}`,
      BODY.replace('approval.decided', 'approval.decidex'),
      T,
    ],
    ['garbage', SECRET, 'garbage', BODY, T],
    ['no signature', SECRET, `t=${T}`, BODY, T],
    ['no timestamp', SECRET, `v1=${HEX}`, BODY, T],
    ['a timestamp that is not a number', SECRET, `t=abc,v1=${HEX}`, BODY, T],
    ['an empty header', SECRET, '', BODY, T],
  ])('G3 the receiver refuses %s', (_label, secret, header, body, now) => {
    expect(verifyWebhookSignature(secret, header, body, now)).toBe(false);
  });

  it('G4 one matching v1 is enough; the tolerance can be narrowed', () => {
    const header = `t=${T},v1=00ff,v1=${HEX}`;
    expect(verifyWebhookSignature(SECRET, header, BODY, T)).toBe(true);
    expect(verifyWebhookSignature(SECRET, header, BODY, T + 11, 10)).toBe(false);
  });

  it('G5 refuses a timestamp that is not whole seconds', () => {
    expect(() => signWebhookBody(SECRET, 1.5, BODY)).toThrow(
      'timestampSeconds must be a whole number of seconds',
    );
    expect(() => signWebhookBody(SECRET, -1, BODY)).toThrow(
      'timestampSeconds must be a whole number of seconds',
    );
  });
});
