// The SQL behind the Postal bounce webhook (the BounceStore in bounce.service.ts).
// Serves the Reliability NFR: a hard-bounced address stops receiving the emails still waiting for it.
//
// app.outbox has no column or status for "bounced" (its status CHECK allows pending, sending, sent, dead
// only, and a schema change is a migration, which this unit does not own). So a bounce is recorded in what
// exists today: the row that carried the message gets last_error = 'bounced (hard|soft)', and for a hard
// bounce the still-pending rows for the same recipient in the same tenant become `dead`. Nothing yet stops
// a NEW email being queued for that address; that needs a persistent flag on the recipient (see the
// hand-back for the migration that adds it).
//
// The tenant comes from the matched outbox row, never from the webhook payload. The tenant is found through
// SYSTEM_DB by the provider message id; each tenant's rows are then updated in that tenant's scope.
// A row is also found by the Message-ID the drainer stored when it claimed the row (message_id), so a bounce for a send whose result was never recorded still finds it.
import { outbox } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, or, sql } from 'drizzle-orm';

import { DB, type Db, inTransaction } from '../db/db.module';
import { SYSTEM_DB, type SystemDb } from '../db/system-db';
import { runWithTenantScope } from '../db/tenant-scope';
import { type BounceMark, BounceStore } from './bounce.service';

@Injectable()
export class SqlBounceStore extends BounceStore {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SYSTEM_DB) private readonly systemDb: SystemDb,
  ) {
    super();
  }

  async markBounced({ messageId, kind }: BounceMark): Promise<number> {
    // nodemailer returns the Message-ID with angle brackets and Postal reports it without: match both.
    const ids = [messageId, `<${messageId}>`];
    const owners = await this.systemDb
      .select({ tenantId: outbox.tenantId })
      .from(outbox)
      .where(or(inArray(outbox.providerMessageId, ids), eq(outbox.messageId, messageId)));
    let total = 0;
    for (const tenantId of new Set(owners.map((row) => row.tenantId))) {
      total += await runWithTenantScope(tenantId, () =>
        this.markInTenant(tenantId, ids, messageId, kind),
      );
    }
    return total;
  }

  /** Not withTx: that needs an actor and an entity, and app.outbox has no audit trigger. */
  private markInTenant(
    tenantId: string,
    ids: string[],
    messageId: string,
    kind: BounceMark['kind'],
  ): Promise<number> {
    return inTransaction(this.db, async (tx) => {
      await tx.execute(sql`SELECT set_config('bos.tenant_id', ${tenantId}, true)`);
      const matched = await tx
        .update(outbox)
        .set({ lastError: `bounced (${kind})` })
        .where(
          and(
            or(inArray(outbox.providerMessageId, ids), eq(outbox.messageId, messageId)),
            eq(outbox.tenantId, tenantId),
          ),
        )
        .returning({ tenantId: outbox.tenantId, toEmail: outbox.toEmail });

      if (kind === 'hard') {
        const recipients = new Map(
          matched.map((r) => [`${r.tenantId}\n${r.toEmail.toLowerCase()}`, r] as const),
        );
        for (const r of recipients.values()) {
          await tx
            .update(outbox)
            .set({ status: 'dead', claimedAt: null, lastError: 'recipient bounced' })
            .where(
              and(
                eq(outbox.tenantId, r.tenantId),
                sql`lower(${outbox.toEmail}) = ${r.toEmail.toLowerCase()}`,
                eq(outbox.status, 'pending'),
              ),
            );
        }
      }
      return matched.length;
    });
  }
}
