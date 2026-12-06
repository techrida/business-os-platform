// Finds which tenant and entity own a connection before anything else of an inbound message is trusted. The only
// file of the integrations module that reads across tenants (SYSTEM_DB, listed in SYSTEM_DB_IMPORTERS).
import { Inject, Injectable } from '@nestjs/common';

import { SYSTEM_DB, type SystemDb } from '../db/system-db';
import type { TxScope } from '../db/tx';

@Injectable()
export class InboundOwnerLookup {
  constructor(@Inject(SYSTEM_DB) private readonly systemDb: SystemDb) {}

  /** The tenant and entity of a connection of this adapter, found across tenants. Null when there is none. */
  find(_connectionId: string, _adapterKey: string): Promise<TxScope | null> {
    throw new Error('not implemented');
  }
}
