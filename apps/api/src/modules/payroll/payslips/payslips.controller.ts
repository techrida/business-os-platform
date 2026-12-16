// HTTP routes of payslip publication (P7 unit F31): publish and unpublish on a run, and the payroll staff list
// under /v1/payroll. Thin: parsing here, every rule and the permission check in the service and @Can.
import {
  PayslipListQuerySchema,
  PublishPayslipsBodySchema,
  UnpublishPayslipsBodySchema,
  type PayrollRunDetailDto,
  type PayslipRowDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { AnyAuthenticated, Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list/total-count';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { PayslipsService } from './payslips.service';

@Controller('v1/payroll')
export class PayslipsController {
  constructor(private readonly payslips: PayslipsService) {}

  @Post('runs/:id/payslips/publish')
  @HttpCode(200)
  @Can('payroll.payslip.publish')
  publish(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PayrollRunDetailDto> {
    const body = parseOr400(PublishPayslipsBodySchema, raw);
    return this.payslips.publish(id, body, requireIdempotencyKey(key));
  }

  @Post('runs/:id/payslips/unpublish')
  @HttpCode(200)
  @Can('payroll.payslip.publish')
  unpublish(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<PayrollRunDetailDto> {
    const body = parseOr400(UnpublishPayslipsBodySchema, raw);
    return this.payslips.unpublish(id, body, requireIdempotencyKey(key));
  }

  @Get('payslips')
  @AnyAuthenticated()
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PayslipRowDto[]> {
    const query = parseOr400(PayslipListQuerySchema, raw);
    const { rows, total } = await this.payslips.list(query);
    setTotalCount(res, total);
    return rows;
  }
}
