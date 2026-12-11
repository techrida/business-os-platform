// StatementService (P7 C26): reads a customer's receivable open items for a period and renders the statement PDF for
// staff and for the customer portal. Nothing is stored (CH-26). The portal route carries no customer id: it always
// uses the caller's own party, in the default entity only.
import type { PortalStatementStatus, StatementQuery } from '@bos/contracts';
import { Inject, Injectable, Optional } from '@nestjs/common';

import type { Principal } from '../../../platform/authz/principal';
import { AuthzService } from '../../../platform/authz/authz.service';
import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { RECEIVABLES_CLOCK } from '../receivables.service';
import type { StatementData } from './statement-build';
import { STATEMENT_PDF, type StatementPdf } from './statement-pdf';

@Injectable()
export class StatementService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    @Inject(STATEMENT_PDF) private readonly pdf: StatementPdf | null,
    @Optional() @Inject(RECEIVABLES_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  read(
    tx: DbTransaction,
    scope: TxScope,
    input: { customerPartyId: string; from: string; to: string },
  ): Promise<StatementData> {
    void tx;
    void scope;
    void input;
    throw new Error('not implemented');
  }

  render(
    tx: DbTransaction,
    scope: TxScope,
    input: { customerPartyId: string; from: string; to: string },
  ): Promise<Buffer> {
    void tx;
    void scope;
    void input;
    throw new Error('not implemented');
  }

  staffPdf(
    scope: TxScope,
    actor: Actor,
    customerPartyId: string,
    query: StatementQuery,
  ): Promise<Buffer> {
    void scope;
    void actor;
    void customerPartyId;
    void query;
    throw new Error('not implemented');
  }

  portalPdf(caller: Principal, actor: Actor, query: StatementQuery): Promise<Buffer> {
    void caller;
    void actor;
    void query;
    throw new Error('not implemented');
  }

  portalStatus(caller: Principal, actor: Actor): Promise<PortalStatementStatus> {
    void caller;
    void actor;
    throw new Error('not implemented');
  }
}
