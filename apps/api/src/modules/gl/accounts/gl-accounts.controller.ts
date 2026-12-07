// REST routes of the chart of accounts, account roles, account links and chart changes under /v1/gl (P7 unit F04).
// Thin: parsing here, the rules in the services. Reads need gl.account.read, writes gl.account.write; every write
// takes an Idempotency-Key (except the audited export). A write answers 200/201 when it applied and 202 with the stored change from trial on.
import {
  CreateGlAccountBodySchema,
  GlAccountLinkListQuerySchema,
  GlAccountListQuerySchema,
  GlConfigChangeListQuerySchema,
  LoadChartTemplateBodySchema,
  RetireGlAccountBodySchema,
  SetGlAccountLinksBodySchema,
  SetGlAccountRolesBodySchema,
  UpdateGlAccountBodySchema,
  VersionBodySchema,
  type GlAccountDto,
  type GlAccountLinkDto,
  type GlAccountRoleDto,
  type GlConfigChangeDto,
  type GlLinkOwnerDto,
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
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list/total-count';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { GlAccountMapService } from './gl-account-map.service';
import { GlAccountsService } from './gl-accounts.service';
import { GlConfigChangesService, type GlWriteResult } from './gl-config-changes.service';

/** Sets the status the service chose (applied or waiting) and returns the body. */
function answer<T>(res: Response, result: GlWriteResult<T>): T | GlConfigChangeDto {
  res.status(result.status);
  return result.body;
}

@Controller('v1/gl')
export class GlAccountsController {
  constructor(
    private readonly accounts: GlAccountsService,
    private readonly map: GlAccountMapService,
    private readonly changes: GlConfigChangesService,
  ) {}

  /** 200 with every account of the entity, as a tree in code order (no paging). */
  @Get('accounts')
  @Can('gl.account.read')
  list(@Query() raw: unknown): Promise<GlAccountDto[]> {
    return this.accounts.list(parseOr400(GlAccountListQuerySchema, raw));
  }

  /** 200 with the chart for CSV; records gl.account.exported (R-97). */
  @Post('accounts/export')
  @HttpCode(200)
  @Can('gl.account.read')
  export(@Body() raw: unknown): Promise<GlAccountDto[]> {
    return this.accounts.export(parseOr400(GlAccountListQuerySchema, raw ?? {}));
  }

  /** 201 with the account, or 202 with the change. 409 gl_account_code_taken; 422 gl_account_parent_invalid. */
  @Post('accounts')
  @Can('gl.account.write')
  async create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GlAccountDto | GlConfigChangeDto> {
    const body = parseOr400(CreateGlAccountBodySchema, raw);
    return answer(res, await this.accounts.create(body, requireIdempotencyKey(key)));
  }

  /** 201 with the loaded chart, or 202 with the change. 409 gl_chart_not_empty. */
  @Post('accounts/template')
  @Can('gl.account.write')
  async loadTemplate(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GlAccountDto[] | GlConfigChangeDto> {
    const body = parseOr400(LoadChartTemplateBodySchema, raw);
    return answer(res, await this.accounts.loadTemplate(body, requireIdempotencyKey(key)));
  }

  /** 200 with the account, or 202 with the change. 404; 409 conflict, gl_account_has_lines; 422. */
  @Patch('accounts/:id')
  @Can('gl.account.write')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GlAccountDto | GlConfigChangeDto> {
    const body = parseOr400(UpdateGlAccountBodySchema, raw);
    return answer(res, await this.accounts.update(id, body, requireIdempotencyKey(key)));
  }

  /** 200 with the account, or 202 with the change. 404; 409 conflict, gl_account_in_use. */
  @Post('accounts/:id/retire')
  @Can('gl.account.write')
  async retire(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GlAccountDto | GlConfigChangeDto> {
    const body = parseOr400(RetireGlAccountBodySchema, raw);
    return answer(res, await this.accounts.retire(id, body, requireIdempotencyKey(key)));
  }

  /** 200 with the 32 roles in GL_ACCOUNT_ROLES order. */
  @Get('account-roles')
  @Can('gl.account.read')
  listRoles(): Promise<GlAccountRoleDto[]> {
    return this.map.listRoles();
  }

  /** 200 with the roles, or 202 with the change. 409 conflict; 422 gl_role_account_*. */
  @Put('account-roles')
  @Can('gl.account.write')
  async setRoles(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GlAccountRoleDto[] | GlConfigChangeDto> {
    const body = parseOr400(SetGlAccountRolesBodySchema, raw);
    return answer(res, await this.map.setRoles(body, requireIdempotencyKey(key)));
  }

  /** 200 with each link owner type and the rows it offers. */
  @Get('link-owners')
  @Can('gl.account.read')
  listLinkOwners(): Promise<GlLinkOwnerDto[]> {
    return this.map.listLinkOwners();
  }

  /** 200 with the links of the entity. */
  @Get('account-links')
  @Can('gl.account.read')
  listLinks(@Query() raw: unknown): Promise<GlAccountLinkDto[]> {
    return this.map.listLinks(parseOr400(GlAccountLinkListQuerySchema, raw));
  }

  /** 200 with the links, or 202 with the change. 404 owner row; 422 gl_link_purpose_invalid. */
  @Put('account-links')
  @Can('gl.account.write')
  async setLinks(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GlAccountLinkDto[] | GlConfigChangeDto> {
    const body = parseOr400(SetGlAccountLinksBodySchema, raw);
    return answer(res, await this.map.setLinks(body, requireIdempotencyKey(key)));
  }

  /** 200 with the changes, newest first; X-Total-Count holds the count. */
  @Get('config-changes')
  @Can('gl.account.read')
  async listChanges(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GlConfigChangeDto[]> {
    const { rows, total } = await this.changes.list(parseOr400(GlConfigChangeListQuerySchema, raw));
    setTotalCount(res, total);
    return rows;
  }

  /** 200 with the withdrawn change. 403 not_requester; 404; 409 conflict, invalid_transition. */
  @Post('config-changes/:id/withdraw')
  @Can('gl.account.write')
  withdraw(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<GlConfigChangeDto> {
    const body = parseOr400(VersionBodySchema, raw);
    return this.changes.withdraw(id, body, requireIdempotencyKey(key));
  }
}
