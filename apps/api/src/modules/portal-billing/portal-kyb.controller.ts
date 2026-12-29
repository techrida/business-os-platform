// Customer portal KYB standing route (Unit 1): the payment pages need to know whether invoice payments can be
// submitted before showing the form or the pay button. Only the approved flag leaves the API; the case itself is
// read under verification.read on the staff side.
import type { PortalKybStatus } from '@bos/contracts';
import { Controller, Get, Inject, Injectable } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { DB, type Db } from '../../platform/db/db.module';
import { assertCustomerCaller, PortalCaller } from '../portal/portal.caller';
import { customerKybStatus } from '../verification/kyb-gate';
import { isKybVerified } from '../verification/verification.rules';

@Injectable()
export class PortalKybService {
  constructor(
    private readonly caller: PortalCaller,
    @Inject(DB) private readonly db: Db,
  ) {}

  async status(): Promise<PortalKybStatus> {
    const p = this.caller.current();
    assertCustomerCaller(p);
    const status = await customerKybStatus(this.db, p.tenantId, p.partyId as string);
    return { verified: isKybVerified(status) };
  }
}

@Controller('v1/portal/kyb-status')
export class PortalKybController {
  constructor(private readonly kyb: PortalKybService) {}

  /** 200 `{ verified }`: whether the caller's company KYB case is approved. 403 for a non-customer caller. */
  @Get()
  @Can('portal.invoice.read')
  status(): Promise<PortalKybStatus> {
    return this.kyb.status();
  }
}
