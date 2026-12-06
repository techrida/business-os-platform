// Seals connection credentials and call inputs with the field keyring. The context string names the row, so a
// ciphertext copied to another row does not open.
import { Injectable } from '@nestjs/common';

import { CoreConfig } from '../config/config';

@Injectable()
export class IntegrationSecrets {
  constructor(private readonly config: CoreConfig) {}

  sealCredentials(_connectionId: string, _value: unknown): Buffer {
    throw new Error('not implemented');
  }

  openCredentials(_connectionId: string, _stored: Buffer): unknown {
    throw new Error('not implemented');
  }

  sealInput(_callId: string, _value: unknown): Buffer {
    throw new Error('not implemented');
  }

  openInput(_callId: string, _stored: Buffer): unknown {
    throw new Error('not implemented');
  }
}
