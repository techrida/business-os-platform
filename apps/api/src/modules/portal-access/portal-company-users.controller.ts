import {
  InvitePortalCompanyUserBodySchema,
  UpdatePortalCompanyUserBodySchema,
  type PortalCompanyUser,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { PortalCompanyUsersService } from './portal-company-users.service';

@Controller('v1/portal/users')
export class PortalCompanyUsersController {
  constructor(private readonly users: PortalCompanyUsersService) {}

  @Get()
  @Can('portal.users.manage')
  list(): Promise<PortalCompanyUser[]> {
    return this.users.list();
  }

  @Post()
  @Can('portal.users.manage')
  async invite(
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PortalCompanyUser> {
    const result = await this.users.invite(
      parseOr400(InvitePortalCompanyUserBodySchema, body),
      requireIdempotencyKey(key),
    );
    res.status(result.status);
    return result.response;
  }

  @Patch(':id')
  @Can('portal.users.manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ): Promise<PortalCompanyUser> {
    return this.users.update(id, parseOr400(UpdatePortalCompanyUserBodySchema, body));
  }

  /** Cancels an invitation the colleague has not accepted: 204, or 409 invite_accepted once they have. */
  @Post(':id/cancel-invite')
  @HttpCode(204)
  @Can('portal.users.manage')
  cancelInvite(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.users.cancelInvite(id);
  }
}
