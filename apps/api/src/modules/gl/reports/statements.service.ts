import type {
  BalanceSheetQuery,
  ReportLayoutKind,
  StatementDto,
  StatementQuery,
} from '@bos/contracts';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { GlPosterService } from '../engine/gl-poster.service';
import { GlJournalsCaller } from '../journals/gl-journals.caller';

export const GL_REPORT_ERROR_CODES = {
  report_layout_missing: HttpStatus.CONFLICT,
  report_layout_not_draft: HttpStatus.CONFLICT,
  report_layout_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  report_layout_unmapped_accounts: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type GlReportErrorCode = keyof typeof GL_REPORT_ERROR_CODES;

export class GlReportError extends HttpException {
  constructor(
    readonly code: GlReportErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, GL_REPORT_ERROR_CODES[code]);
  }
}

@Injectable()
export class StatementsService {
  constructor(
    @Inject(DB) _db: Db,
    _caller: GlJournalsCaller,
    _audit: AuditService,
    _poster: GlPosterService,
    _examples: ExampleConfigRegistry,
  ) {}

  profitAndLoss(_query: StatementQuery): Promise<StatementDto> {
    throw new Error('not implemented');
  }

  balanceSheet(_query: BalanceSheetQuery): Promise<StatementDto> {
    throw new Error('not implemented');
  }

  compute(
    _tx: DbTransaction,
    _scope: TxScope,
    _input: {
      kind: ReportLayoutKind;
      range: { from: string | null; to: string };
      compare: { from: string | null; to: string } | null;
      dims: { projectId?: string; costCenterId?: string; departmentId?: string };
    },
  ): Promise<StatementDto> {
    throw new Error('not implemented');
  }

  recordExport(_kind: string, _entityId: string, _meta: Record<string, string>): Promise<void> {
    throw new Error('not implemented');
  }
}
