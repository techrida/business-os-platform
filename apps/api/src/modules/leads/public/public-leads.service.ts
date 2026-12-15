import type { LeadIngestBody, PublicLeadCreatedDto } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { LeadIntakeService } from '../lead-intake.service';
import { NotifyService } from '../../../platform/notify/notify.service';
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
  create(_idempotencyKey: string, _body: LeadIngestBody): Promise<PublicLeadCreatedDto> {
    throw new Error('not implemented');
  }
}
