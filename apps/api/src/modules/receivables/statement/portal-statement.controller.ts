// HTTP routes of the portal statement (P7 C26): whether the caller's company offers it, and the PDF of the caller's
// own party. The route carries no customer id (AC-4): the service always uses caller.partyId.
import { COMMERCIAL_ERROR_CODES, type PortalStatementStatus, StatementQuerySchema } from '@bos/contracts';
import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { PortalCaller, PortalTxActor } from '../portal/portal.caller';
import { StatementService } from './statement.service';

@Controller('v1/portal')
export class PortalStatementController {
  constructor(
    private readonly statements: StatementService,
    private readonly caller: PortalCaller,
    private readonly actor: PortalTxActor,
  ) {}

  /** 200 `{ enabled }`: the portal offers the statement while the company switch is on in its default entity. */
  @Get('statement')
  @Can('portal.invoice.read')
  status(): Promise<PortalStatementStatus> {
    return this.statements.portalStatus(this.caller.current(), this.actor.current());
  }

  /** 200 with the caller's own statement PDF. 400 invalid_period; 404 switch off or not the default entity. */
  @Get('statement.pdf')
  @Can('portal.invoice.read')
  async pdf(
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
    const buffer = await this.statements.portalPdf(
      this.caller.current(),
      this.actor.current(),
      parsed.data,
    );
    res.setHeader(
      'content-disposition',
      `attachment; filename="statement-${parsed.data.from}-${parsed.data.to}.pdf"`,
    );
    res.setHeader('cache-control', 'no-store');
    return new StreamableFile(buffer, { type: 'application/pdf' });
  }
}
