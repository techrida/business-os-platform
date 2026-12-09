// The webhook signing secret (unit X-S04): sealed per webhook with the field cipher.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/webhooks/webhooks.secret.test.ts
import { randomBytes, randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { type CoreConfig, FieldKeyring } from '../config/config';
import { FieldCipherError } from '../crypto/field-cipher';
import { newWebhookSecret, WebhookSecretBox } from './webhooks.secret';

const SECRET = '0123456789abcdef'.repeat(4);
const ring = new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]]));
const box = new WebhookSecretBox({ FIELD_ENC_KEYS: ring } as unknown as CoreConfig);

describe('webhook secret', () => {
  it('K1 seals and opens a secret for one webhook', () => {
    const id = randomUUID();
    const sealed = box.seal(id, SECRET);
    expect(box.open(id, sealed)).toBe(SECRET);
    expect(sealed.toString('utf8')).not.toContain(SECRET);
  });

  it('K2 a sealed secret does not open for another webhook', () => {
    const sealed = box.seal(randomUUID(), SECRET);
    expect(() => box.open(randomUUID(), sealed)).toThrow(FieldCipherError);
  });

  it('K3 a new secret is 64 random hex characters', () => {
    const a = newWebhookSecret();
    const b = newWebhookSecret();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });

  it('K4 refuses to seal without a keyring', () => {
    const bare = new WebhookSecretBox({ FIELD_ENC_KEYS: undefined } as unknown as CoreConfig);
    expect(() => bare.seal(randomUUID(), SECRET)).toThrow(
      'FIELD_ENC_KEYS is not set: webhook secrets cannot be sealed or opened',
    );
  });
});
