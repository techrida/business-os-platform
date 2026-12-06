// Finds which tenant and entity own a connection before anything else of an inbound message is trusted. The only
// file of the integrations module that reads across tenants (SYSTEM_DB, listed in SYSTEM_DB_IMPORTERS).
import { integrationConnections } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import { SYSTEM_DB, type SystemDb } from '../db/system-db';
import type { TxScope } from '../db/tx';

@Injectable()
export class InboundOwnerLookup {
  constructor(@Inject(SYSTEM_DB) private readonly systemDb: SystemDb) {}

  /** The tenant and entity of a connection of this adapter, found across tenants. Null when there is none. */
  async find(connectionId: string, adapterKey: string): Promise<TxScope | null> {
    const [row] =
      // eslint-disable-next-line bos/no-unscoped-query -- the tenant is what this read finds (SYSTEM_DB, inbound route)
      await this.systemDb
        .select({
          tenantId: integrationConnections.tenantId,
          organizationId: integrationConnections.organizationId,
        })
        .from(integrationConnections)
        .where(
          and(
            eq(integrationConnections.id, connectionId),
            eq(integrationConnections.adapterKey, adapterKey),
          ),
        )
        .limit(1);
    return row ?? null;
  }
}
