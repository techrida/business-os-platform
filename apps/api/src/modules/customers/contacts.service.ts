import {
  type ContactDto,
  type RemindersOptOutDto,
  type RemoveContactBody,
  type SetRemindersOptOutBody,
  type UpdateContactBody,
} from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import { DB, type Db } from '../../platform/db/db.module';
import { CustomersCaller } from './customers.caller';
import { CUSTOMERS_CLOCK, CustomersService } from './customers.service';

@Injectable()
export class CustomerContactsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly caller: CustomersCaller,
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
    @Optional() @Inject(CUSTOMERS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  update(_customerId: string, _contactId: string, _body: UpdateContactBody): Promise<ContactDto> {
    throw new Error('not implemented');
  }

  remove(_customerId: string, _contactId: string, _body: RemoveContactBody): Promise<void> {
    throw new Error('not implemented');
  }

  setRemindersOptOut(
    _customerId: string,
    _body: SetRemindersOptOutBody,
  ): Promise<RemindersOptOutDto> {
    throw new Error('not implemented');
  }
}
