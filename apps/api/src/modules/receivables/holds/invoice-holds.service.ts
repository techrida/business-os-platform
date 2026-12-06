// InvoiceHoldsService: puts an issued invoice on hold, as a dispute or a plain hold, and resolves the hold with a note
// (unit C24, US-310).
import {
  type InvoiceHoldDto,
  type OpenInvoiceHoldBody,
  type ResolveInvoiceHoldBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { type Actor, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { readOpenHoldInvoiceIds } from './open-holds';

@Injectable()
export class InvoiceHoldsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
  ) {}

  list(_scope: TxScope, _actor: Actor, _invoiceId: string): Promise<InvoiceHoldDto[]> {
    throw new Error('not implemented');
  }

  open(
    _scope: TxScope,
    _actor: Actor,
    _invoiceId: string,
    _body: OpenInvoiceHoldBody,
    _idempotencyKey: string,
  ): Promise<InvoiceHoldDto> {
    throw new Error('not implemented');
  }

  resolve(
    _scope: TxScope,
    _actor: Actor,
    _holdId: string,
    _body: ResolveInvoiceHoldBody,
    _idempotencyKey: string,
  ): Promise<InvoiceHoldDto> {
    throw new Error('not implemented');
  }

  /** For C25 (names/commercial/api.md:396-397). */
  openHoldInvoiceIds(
    tx: DbTransaction,
    scope: TxScope,
    invoiceIds: readonly string[],
  ): Promise<Set<string>> {
    return readOpenHoldInvoiceIds(tx, scope, invoiceIds);
  }
}
