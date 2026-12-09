// The webhook signing secret (unit X-S04): made once, shown once, stored sealed with the field cipher under the
// context `webhook_subscriptions:<id>`, so a sealed value copied to another webhook does not open.
import { randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { CoreConfig } from '../config/config';
import { FieldCipher } from '../crypto/field-cipher';

/** 32 random bytes as 64 lower-case hex characters. */
export function newWebhookSecret(): string {
  return randomBytes(32).toString('hex');
}

/** The field-cipher context of one subscription's secret: `webhook_subscriptions:<id>`. */
export function webhookSecretContext(subscriptionId: string): string {
  return `webhook_subscriptions:${subscriptionId}`;
}

@Injectable()
export class WebhookSecretBox {
  private cipher: FieldCipher | undefined;

  constructor(private readonly config: CoreConfig) {}

  seal(subscriptionId: string, secret: string): Buffer {
    return this.cipherOrThrow().encrypt(secret, webhookSecretContext(subscriptionId));
  }

  /** Throws FieldCipherError when the value does not open with this subscription's context. */
  open(subscriptionId: string, sealed: Buffer): string {
    return this.cipherOrThrow().decrypt(sealed, webhookSecretContext(subscriptionId));
  }

  /** Built on first use: the worker may run without a keyring until a webhook needs it. */
  private cipherOrThrow(): FieldCipher {
    if (this.config.FIELD_ENC_KEYS === undefined) {
      throw new Error('FIELD_ENC_KEYS is not set: webhook secrets cannot be sealed or opened');
    }
    this.cipher ??= new FieldCipher(this.config.FIELD_ENC_KEYS);
    return this.cipher;
  }
}
