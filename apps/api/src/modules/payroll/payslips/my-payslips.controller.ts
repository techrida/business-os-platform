// The caller's own payslips (P7 unit F31): the list of published payslips, and the one PDF file route, which needs
// a fresh sign-in before anything is read. Every refusal for a person who is not the owner is the same 404.
import { MyPayslipListQuerySchema, type MyPayslipDto } from '@bos/contracts';
import {
  Controller,
  Get,
  Headers,
  Inject,
  Optional,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';

import type { AuthenticatedRequest } from '../../../platform/auth/claims';
import { JwtVerifier } from '../../../platform/auth/jwt-verifier';
import {
  assertRecentIdToken,
  DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ID_TOKEN_HEADER,
  STEP_UP_MAX_AGE_SECONDS,
} from '../../../platform/auth/step-up';
import { Can } from '../../../platform/authz/decorators';
import { contentDisposition } from '../../../platform/documents/files.controller';
import { setTotalCount } from '../../../platform/list/total-count';
import { parseOr400 } from '../../approvals/approvals.controller';
import { PayslipsService } from './payslips.service';

@Can('payroll.payslip.read')
@Controller('v1/me/payslips')
export class MyPayslipsController {
  constructor(
    private readonly payslips: PayslipsService,
    private readonly verifier: JwtVerifier,
    @Optional()
    @Inject(STEP_UP_MAX_AGE_SECONDS)
    private readonly stepUpMaxAge: number = DEFAULT_STEP_UP_MAX_AGE_SECONDS,
  ) {}

  @Get()
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MyPayslipDto[]> {
    const query = parseOr400(MyPayslipListQuerySchema, raw);
    const { rows, total } = await this.payslips.mine(query);
    setTotalCount(res, total);
    return rows;
  }

  @Get(':id/document')
  async document(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
    @Headers(ID_TOKEN_HEADER) idToken: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    await assertRecentIdToken(
      this.verifier,
      idToken,
      req.auth?.userId,
      Math.floor(Date.now() / 1000),
      this.stepUpMaxAge,
    );
    const file = await this.payslips.openMine(id);
    res.set({
      'Content-Type': file.mime,
      'Content-Disposition': contentDisposition(file.filename),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
      'Content-Length': String(file.size),
    });
    return new StreamableFile(file.stream);
  }
}
