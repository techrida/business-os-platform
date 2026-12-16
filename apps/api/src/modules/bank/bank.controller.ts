import {
  BankBookQuerySchema,
  BankEntryListQuerySchema,
  CancelChequeBodySchema,
  ClearChequeBodySchema,
  ConfirmBankEntryBodySchema,
  MarkPayrollAccountBodySchema,
  RecordBankEntryBodySchema,
  RegisterChequeBodySchema,
  ReverseBankEntryBodySchema,
  BounceChequeBodySchema,
  ChequeListQuerySchema,
  type BankAccountSummaryDto,
  type BankBookDto,
  type BankEntryDto,
  type ChequeDto,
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

import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { BankBookService } from './bank-book.service';
import { BankEntriesService } from './bank-entries.service';
import { ChequesService } from './cheques.service';

@Controller('v1/bank')
export class BankController {
  constructor(
    private readonly book: BankBookService,
    private readonly entries: BankEntriesService,
    private readonly cheques: ChequesService,
  ) {}

  @Get('accounts')
  @Can('bank.read')
  accounts(): Promise<BankAccountSummaryDto[]> {
    return this.book.accounts();
  }

  @Get('accounts/:id/book')
  @Can('bank.read')
  async accountBook(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BankBookDto> {
    const result = await this.book.book(id, parseOr400(BankBookQuerySchema, raw));
    setTotalCount(res, result.total);
    return result.book;
  }

  @Post('accounts/:id/payroll-mark')
  @HttpCode(200)
  @Can('settings.finance.write')
  markPayroll(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankAccountSummaryDto> {
    return this.book.markPayroll(
      id,
      parseOr400(MarkPayrollAccountBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Get('entries')
  @Can('bank.read')
  async listEntries(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BankEntryDto[]> {
    const result = await this.entries.list(parseOr400(BankEntryListQuerySchema, raw));
    setTotalCount(res, result.total);
    return result.items;
  }

  @Post('entries')
  @HttpCode(201)
  @Can('bank.entry.record')
  recordEntry(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankEntryDto> {
    return this.entries.record(
      parseOr400(RecordBankEntryBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post('entries/:id/confirm')
  @HttpCode(200)
  @Can('bank.entry.confirm')
  confirmEntry(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankEntryDto> {
    return this.entries.confirm(
      id,
      parseOr400(ConfirmBankEntryBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post('entries/:id/reverse')
  @HttpCode(200)
  @Can('bank.entry.confirm')
  reverseEntry(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankEntryDto> {
    return this.entries.reverse(
      id,
      parseOr400(ReverseBankEntryBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Get('cheques')
  @Can('bank.read')
  async listCheques(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ChequeDto[]> {
    const result = await this.cheques.list(parseOr400(ChequeListQuerySchema, raw));
    setTotalCount(res, result.total);
    return result.items;
  }

  @Post('cheques')
  @HttpCode(201)
  @Can('bank.entry.record')
  registerCheque(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<ChequeDto> {
    return this.cheques.register(
      parseOr400(RegisterChequeBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post('cheques/:id/clear')
  @HttpCode(200)
  @Can('bank.entry.record')
  clearCheque(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<ChequeDto> {
    return this.cheques.clear(
      id,
      parseOr400(ClearChequeBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post('cheques/:id/bounce')
  @HttpCode(200)
  @Can('bank.entry.confirm')
  bounceCheque(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<ChequeDto> {
    return this.cheques.bounce(
      id,
      parseOr400(BounceChequeBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post('cheques/:id/cancel')
  @HttpCode(200)
  @Can('bank.entry.record')
  cancelCheque(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<ChequeDto> {
    return this.cheques.cancel(
      id,
      parseOr400(CancelChequeBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
