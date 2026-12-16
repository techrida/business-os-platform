import type {
  AmendTaxReturnBody,
  FileTaxReturnBody,
  OpenTaxReturnBody,
  TaxReturnDto,
  TaxReturnExportQuery,
  TaxReturnListQuery,
  VersionBody,
} from '@bos/contracts';
import { HttpException, HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { GlPosterService } from '../../gl/engine/gl-poster.service';
import { LedgerService } from '../../ledger/ledger.service';
import { TaxReturnReader } from './tax-return.reader';
import { TaxReturnsCaller } from './tax-returns.caller';

export const TAX_RETURN_ERROR_CODES = {
  TAX_RETURN_EXISTS: HttpStatus.CONFLICT,
  TAX_RETURN_UNPOSTED_EVENTS: HttpStatus.CONFLICT,
  vat_filing_disabled: HttpStatus.CONFLICT,
  TAX_RETURN_NOT_PREPARED: HttpStatus.CONFLICT,
  TAX_PAYMENT_EXCEEDS_LIABILITY: HttpStatus.CONFLICT,
  TAX_RETURN_PROOF_REQUIRED: HttpStatus.UNPROCESSABLE_ENTITY,
  decided_on_in_future: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type TaxReturnErrorCode = keyof typeof TAX_RETURN_ERROR_CODES;
export class TaxReturnError extends HttpException {
  constructor(
    readonly code: TaxReturnErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, TAX_RETURN_ERROR_CODES[code]);
  }
}

export const TAX_RETURNS_CLOCK = Symbol('TAX_RETURNS_CLOCK');
export const TAX_RETURN_AUDIT_ENTITY = 'tax_returns';

@Injectable()
export class TaxReturnsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: TaxReturnsCaller,
    private readonly reader: TaxReturnReader,
    private readonly ledger: LedgerService,
    private readonly poster: GlPosterService,
    @Optional() @Inject(TAX_RETURNS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}
  list(_query: TaxReturnListQuery): Promise<{ rows: TaxReturnDto[]; total: number }> {
    throw new Error('not implemented');
  }
  get(_id: string, _query: TaxReturnExportQuery): Promise<TaxReturnDto> {
    throw new Error('not implemented');
  }
  open(_body: OpenTaxReturnBody, _idempotencyKey: string): Promise<TaxReturnDto> {
    throw new Error('not implemented');
  }
  prepare(_id: string, _body: VersionBody, _idempotencyKey: string): Promise<TaxReturnDto> {
    throw new Error('not implemented');
  }
  file(_id: string, _body: FileTaxReturnBody, _idempotencyKey: string): Promise<TaxReturnDto> {
    throw new Error('not implemented');
  }
  amend(_id: string, _body: AmendTaxReturnBody, _idempotencyKey: string): Promise<TaxReturnDto> {
    throw new Error('not implemented');
  }
}
