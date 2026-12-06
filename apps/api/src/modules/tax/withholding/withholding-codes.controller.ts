// HTTP routes of the withholding (TDS) codes (P7 unit F20). Thin on purpose: parse, then call
// WithholdingCodesService. GET /v1/withholding-codes moved here from quotations/reference with the same answer; the
// editor routes are behind settings.finance.write. `all` is declared before the `:id` routes (Nest matches in order).
import {
  CreateWithholdingCodeBodySchema,
  UpdateWithholdingCodeBodySchema,
  VersionBodySchema,
  type WithholdingCode,
  type WithholdingCodeDto,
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
} from '@nestjs/common';

import { AnyAuthenticated, Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { WithholdingCodesService } from './withholding-codes.service';

@Controller('v1/withholding-codes')
export class WithholdingCodesController {
  constructor(private readonly codes: WithholdingCodesService) {}

  /**
   * Current payable TDS codes for staff bill entry and the Tax settings page; tenant-level, like VAT codes. One @Can
   * names one permission, so WithholdingCodesService checks the any-of grant before reading.
   */
  @Get()
  @AnyAuthenticated()
  listCurrent(): Promise<WithholdingCode[]> {
    return this.codes.listCurrent();
  }

  /** 200 with every period of every code of the tenant, by code then start date, with its flags. */
  @Get('all')
  @Can('settings.finance.write')
  listAll(): Promise<WithholdingCodeDto[]> {
    return this.codes.listAll();
  }

  /** 201 with the new period. 400 bad body, start before today or no Idempotency-Key; 409 overlapping period. */
  @Post()
  @HttpCode(201)
  @Can('settings.finance.write')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<WithholdingCodeDto> {
    return this.codes.create(
      parseOr400(CreateWithholdingCodeBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  /** 200 with the changed period. 404 unknown; 409 stale, overlapping, or a locked field of a code on documents. */
  @Patch(':id')
  @Can('settings.finance.write')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<WithholdingCodeDto> {
    return this.codes.update(
      id,
      parseOr400(UpdateWithholdingCodeBodySchema, body),
      requireIdempotencyKey(key),
    );
  }

  /** 200 with the period, ending tomorrow. 404 unknown; 409 stale, not started or already ended. */
  @Post(':id/retire')
  @HttpCode(200)
  @Can('settings.finance.write')
  retire(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<WithholdingCodeDto> {
    return this.codes.retire(id, parseOr400(VersionBodySchema, body), requireIdempotencyKey(key));
  }
}
