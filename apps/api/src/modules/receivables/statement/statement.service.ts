import type { PortalStatementStatus, StatementQuery } from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { RECEIVABLES_CLOCK } from '../receivables.service';
import type { StatementData } from './statement-build';
import { STATEMENT_PDF, type StatementPdf } from './statement-pdf';
@Injectable()
export class StatementService {
  constructor(@Inject(DB) private readonly db: Db, private readonly authz: AuthzService, private readonly audit: AuditService, @Inject(STATEMENT_PDF) private readonly pdf: StatementPdf | null, @Optional() @Inject(RECEIVABLES_CLOCK) private readonly clock: () => Date = () => new Date()) {}
  read(_tx: DbTransaction, _scope: TxScope, _input: { customerPartyId: string; from: string; to: string }): Promise<StatementData> { throw new Error('not implemented'); }
  staffPdf(_scope: TxScope, _actor: Actor, _customerPartyId: string, _query: StatementQuery): Promise<Buffer> { throw new Error('not implemented'); }
  portalPdf(_caller: Principal, _actor: Actor, _query: StatementQuery): Promise<Buffer> { throw new Error('not implemented'); }
  portalStatus(_caller: Principal, _actor: Actor): Promise<PortalStatementStatus> { throw new Error('not implemented'); }
}
