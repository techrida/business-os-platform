// Routes of bank statement import (P7 unit F18), under /v1/bank/statements. Thin on purpose: the upload is read
// here (statement-body.ts), every rule is in BankStatementsService.
//   GET  /v1/bank/statements                          200 the statements, newest first
//   GET  /v1/bank/statements/:id                      200 the statement with its preview rows or imported lines
//   POST /v1/bank/statements?bankAccountId=&filename= body text/csv   201 the previewed statement
//   GET  /v1/bank/statements/profiles/:bankAccountId  200 the import profile
//   PUT  /v1/bank/statements/profiles/:bankAccountId  200 the saved import profile
//   POST /v1/bank/statements/:id/import               200 the imported statement
//   POST /v1/bank/statements/:id/discard              200 the discarded statement
import {
  BankStatementListQuerySchema,
  ImportBankStatementBodySchema,
  PreviewBankStatementQuerySchema,
  SaveBankImportProfileBodySchema,
  VersionBodySchema,
  type BankImportProfileDto,
  type BankStatementDetailDto,
  type BankStatementDto,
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
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { BankStatementsService } from './bank-statements.service';
import { readStatementBody } from './statement-body';

@Controller('v1/bank/statements')
export class BankStatementsController {
  constructor(private readonly statements: BankStatementsService) {}

  @Get()
  @Can('bank.read')
  async list(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BankStatementDto[]> {
    const result = await this.statements.list(parseOr400(BankStatementListQuerySchema, raw));
    setTotalCount(res, result.total);
    return result.rows;
  }

  @Get('profiles/:bankAccountId')
  @Can('bank.statement.import')
  getProfile(
    @Param('bankAccountId', ParseUUIDPipe) bankAccountId: string,
  ): Promise<BankImportProfileDto> {
    return this.statements.getProfile(bankAccountId);
  }

  @Put('profiles/:bankAccountId')
  @Can('bank.statement.import')
  saveProfile(
    @Param('bankAccountId', ParseUUIDPipe) bankAccountId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankImportProfileDto> {
    return this.statements.saveProfile(
      bankAccountId,
      parseOr400(SaveBankImportProfileBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Get(':id')
  @Can('bank.read')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<BankStatementDetailDto> {
    return this.statements.get(id);
  }

  @Post()
  @HttpCode(201)
  @Can('bank.statement.import')
  async preview(@Query() raw: unknown, @Req() req: Request): Promise<BankStatementDetailDto> {
    const query = parseOr400(PreviewBankStatementQuerySchema, raw);
    const csv = await readStatementBody(req);
    return this.statements.preview(query.bankAccountId, query.filename, csv);
  }

  @Post(':id/import')
  @HttpCode(200)
  @Can('bank.statement.import')
  import(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankStatementDetailDto> {
    return this.statements.import(
      id,
      parseOr400(ImportBankStatementBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/discard')
  @HttpCode(200)
  @Can('bank.statement.import')
  discard(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<BankStatementDetailDto> {
    return this.statements.discard(
      id,
      parseOr400(VersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
