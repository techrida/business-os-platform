import type { LeadIngestBody, PublicLeadCreatedDto } from '@bos/contracts';
import { ForbiddenException, Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { withTx } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { LeadIntakeService } from '../lead-intake.service';
import { PublicLeadsCaller } from './public-leads.caller';

/** The Idempotency-Key command name of the public lead route. */
export const PUBLIC_LEAD_CREATE_COMMAND = 'lead.public_create';

@Injectable()
export class PublicLeadsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly intake: LeadIntakeService,
    private readonly notify: NotifyService,
    private readonly caller: PublicLeadsCaller,
  ) {}

  /** Records a website lead for an API client. Idempotent on the key; a known externalRef answers created: false. */
  async create(idempotencyKey: string, body: LeadIngestBody): Promise<PublicLeadCreatedDto> {
    const { scope, actor, principal } = this.caller.current();
    if (principal.machine === undefined) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    }

    const out = await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(
        tx,
        { command: PUBLIC_LEAD_CREATE_COMMAND, key: idempotencyKey, body },
        async () => {
          const result = await this.intake.intake(tx, scope, actor, body);
          return {
            status: 201,
            response: { id: result.leadId, created: result.created },
          };
        },
      ),
    );

    if (!out.replayed && out.response.created) {
      await this.notify.nudge();
    }

    return out.response;
  }
}
