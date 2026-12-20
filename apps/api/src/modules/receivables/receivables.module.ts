// Receivables module (P3 U8): allocations of verified payments to issued invoices and debit notes, their reversal, and
// the receivables reads (statement, customer advance, and the aging in aging/, C19), and promises to pay (F1-Q33; the
// job that marks a missed one lives in PaymentPromiseWorkerModule). Invoice holds (C24):
// /v1/receivables/invoices/:id/holds and /v1/receivables/invoice-holds/:id/resolve. Serves POST
// /v1/payments/:id/allocations[...] and /v1/receivables/* (GET /v1/receivables/aging from AgingController). Imports
// AuditModule, LedgerModule and NotifyModule; the database and AuthzModule are global. Exports the allocation,
// receivables and aging services (U12's credit notes and U13's portal reads may call them).
// Payment reminders (C25): the reminder log and manual send under /v1/receivables; the job lives in
// RemindersWorkerModule.
// C26 adds the statement PDF (staff and portal) under statement/.
import { PortalCaller, PortalTxActor } from '../portal/portal.caller';
import { PortalStatementController } from './statement/portal-statement.controller';
import { StatementController } from './statement/statement.controller';
import { StatementService } from './statement/statement.service';
import { statementPdfProvider } from './statement/statement-pdf';
import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { NotifyModule } from '../../platform/notify/notify.module';
import { LedgerModule } from '../ledger/ledger.module';
import { PartiesModule } from '../parties/parties.module';
import { AgingController } from './aging/aging.controller';
import { AgingService } from './aging/aging.service';
import { AllocationsService } from './allocations.service';
import { InvoiceHoldsController } from './holds/invoice-holds.controller';
import { InvoiceHoldsService } from './holds/invoice-holds.service';
import {
  PaymentAllocationsController,
  ReceivablesCaller,
  ReceivablesController,
} from './receivables.controller';
import { ReceivablesService } from './receivables.service';
import { PaymentPromisesController } from './promises/payment-promises.controller';
import { PaymentPromisesService } from './promises/payment-promises.service';
import { RemindersController } from './reminders/reminders.controller';
import { RemindersService } from './reminders/reminders.service';

@Module({
  imports: [AuditModule, LedgerModule, NotifyModule, PartiesModule],
  controllers: [
    PaymentAllocationsController,
    ReceivablesController,
    AgingController,
    PaymentPromisesController,
    InvoiceHoldsController,
    RemindersController,
    StatementController,
    PortalStatementController,
  ],
  providers: [
    AllocationsService,
    ReceivablesService,
    ReceivablesCaller,
    PaymentPromisesService,
    AgingService,
    InvoiceHoldsService,
    RemindersService,
    StatementService,
    statementPdfProvider,
    PortalCaller,
    PortalTxActor,
  ],
  exports: [AllocationsService, ReceivablesService, AgingService],
})
export class ReceivablesModule {}
