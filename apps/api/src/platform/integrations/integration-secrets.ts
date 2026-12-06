// Seals connection credentials and call inputs with the field keyring. The context string names the row, so a
// ciphertext copied to another row does not open.
import { Injectable } from '@nestjs/common';

import { CoreConfig } from '../config/config';
import { FieldCipher } from '../crypto/field-cipher';

@Injectable()
export class IntegrationSecrets {
  private cipher?: FieldCipher;

  constructor(private readonly config: CoreConfig) {}

  sealCredentials(connectionId: string, value: unknown): Buffer {
    return this.open().encrypt(
      JSON.stringify(value),
      'integration_connections.credentials:' + connectionId,
    );
  }

  openCredentials(connectionId: string, stored: Buffer): unknown {
    return JSON.parse(
      this.open().decrypt(stored, 'integration_connections.credentials:' + connectionId),
    );
  }

  sealInput(callId: string, value: unknown): Buffer {
    return this.open().encrypt(JSON.stringify(value), 'integration_calls.input:' + callId);
  }

  openInput(callId: string, stored: Buffer): unknown {
    return JSON.parse(this.open().decrypt(stored, 'integration_calls.input:' + callId));
  }

  /** Throws the error sealing would throw when this process has no keyring; the runner calls it before claiming. */
  assertReady(): void {
    this.open();
  }

  private open(): FieldCipher {
    if (this.config.FIELD_ENC_KEYS === undefined) {
      throw new Error('integrations: FIELD_ENC_KEYS is not set in this process');
    }
    this.cipher ??= new FieldCipher(this.config.FIELD_ENC_KEYS);
    return this.cipher;
  }
}
