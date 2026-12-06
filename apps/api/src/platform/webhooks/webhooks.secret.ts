// The webhook signing secret (unit X-S04): made once, shown once, stored sealed with the field cipher under the
// context `webhook_subscriptions:<id>`, so a sealed value copied to another webhook does not open.
import { Injectable } from '@nestjs/common';

import { CoreConfig } from '../config/config';

/** 32 random bytes as 64 lower-case hex characters. */
export function newWebhookSecret(): string {
  throw new Error('not implemented');
}

/** The field-cipher context of one subscription's secret: `webhook_subscriptions:<id>`. */
export function webhookSecretContext(subscriptionId: string): string {
  void subscriptionId;
  throw new Error('not implemented');
}

@Injectable()
export class WebhookSecretBox {
  constructor(private readonly config: CoreConfig) {}

  seal(subscriptionId: string, secret: string): Buffer {
    void this.config;
    void subscriptionId;
    void secret;
    throw new Error('not implemented');
  }

  /** Throws FieldCipherError when the value does not open with this subscription's context. */
  open(subscriptionId: string, sealed: Buffer): string {
    void subscriptionId;
    void sealed;
    throw new Error('not implemented');
  }
}
