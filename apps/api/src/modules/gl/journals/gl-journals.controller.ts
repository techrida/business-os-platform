import {
  AccountLedgerExportBodySchema,
  AccountLedgerQuerySchema,
  JournalExportBodySchema,
  JournalListQuerySchema,
  ReasonVersionBodySchema,
  type AccountLedgerDto,
  type JournalDetailDto,
  type JournalDto,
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

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list/total-count';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { GlJournalsService } from './gl-journals.service';

@Controller('v1/gl')
export class GlJournalsController {
  constructor(private readonly journals: GlJournalsService) {}

  @Get('journals')
  @Can('gl.journal.read')
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<JournalDto[]> {
    const result = await this.journals.list(parseOr400(JournalListQuerySchema, raw));
    setTotalCount(res, result.total);
    return result.items;
  }

  @Post('journals/export')
  @HttpCode(200)
  @Can('gl.journal.read')
  export(@Body() raw: unknown): Promise<JournalDto[]> {
    return this.journals.exportList(parseOr400(JournalExportBodySchema, raw ?? {}));
  }

  @Get('journals/:id')
  @Can('gl.journal.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<JournalDetailDto> {
    return this.journals.get(id);
  }

  @Post('journals/:id/repost')
  @HttpCode(202)
  @Can('gl.books.manage')
  repost(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<JournalDto> {
    return this.journals.repostJournal(
      id,
      parseOr400(ReasonVersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Get('accounts/:id/ledger')
  @Can('gl.journal.read')
  async ledger(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccountLedgerDto> {
    const result = await this.journals.accountLedger(id, parseOr400(AccountLedgerQuerySchema, raw));
    setTotalCount(res, result.total);
    return result.ledger;
  }

  @Post('accounts/:id/ledger/export')
  @HttpCode(200)
  @Can('gl.journal.read')
  exportLedger(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() raw: unknown,
  ): Promise<AccountLedgerDto> {
    return this.journals.exportLedger(id, parseOr400(AccountLedgerExportBodySchema, raw));
  }
}
