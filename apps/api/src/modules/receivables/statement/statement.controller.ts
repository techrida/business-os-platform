// HTTP route of the staff statement PDF (P7 C26): GET /v1/receivables/customers/:id/statement.pdf?from&to.
// Thin on purpose: parsing here, every rule in StatementService. The route names `ar.read`; the service checks the
// customer and answers 404 for another tenant's or an unknown one.
import { COMMERCIAL_ERROR_CODES, StatementQuerySchema } from '@bos/contracts';
import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { ReceivablesCaller } from '../receivables.controller';
import { StatementService } from './statement.service';

@Controller('v1/receivables')
export class StatementController {
  constructor(
    private readonly statements: StatementService,
    private readonly caller: ReceivablesCaller,
  ) {}

  /** 200 with the statement PDF as an attachment. 400 invalid_period; 404 unknown customer; 503 no renderer. */
  @Get('customers/:id/statement.pdf')
  @Can('ar.read')
  async pdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const parsed = StatementQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'invalid_period',
        message: COMMERCIAL_ERROR_CODES.invalid_period.message,
      });
    }
    const { scope, actor } = this.caller.current();
    const buffer = await this.statements.staffPdf(scope, actor, id, parsed.data);
    res.setHeader(
      'content-disposition',
      `attachment; filename="statement-${parsed.data.from}-${parsed.data.to}.pdf"`,
    );
    res.setHeader('cache-control', 'no-store');
    return new StreamableFile(buffer, { type: 'application/pdf' });
  }
}
