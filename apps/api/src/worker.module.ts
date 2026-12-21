import { Module } from '@nestjs/common';

import { ApprovalsWorkerModule } from './modules/approvals/approvals.worker.module';
import { EvidenceWorkerModule } from './modules/evidence/evidence.worker.module';
import { InvoiceRenderWorkerModule } from './modules/invoices/render/invoice-render.worker.module';
import { PortalLoginPolicyWorkerModule } from './modules/portal-access/portal-login-policy.worker.module';
import { PurchaseOrderRenderWorkerModule } from './modules/procurement/orders/render/purchase-order-render.worker.module';
import { QuotationExpiryWorkerModule } from './modules/quotations/expiry/quotation-expiry.worker.module';
import { QuotationRenderWorkerModule } from './modules/quotations/render/quotation-render.worker.module';
import { PaymentPromiseWorkerModule } from './modules/receivables/promises/payment-promise.worker.module';
import { PartyImportExpiryWorkerModule } from './modules/party-imports/party-import-expiry.worker.module';
import { VendorKycExpiryJobsModule } from './modules/vendors/vendor-kyc-expiry.worker.module';
import { GlPostWorkerModule } from './modules/gl/engine/gl-post.worker.module';
import { GlRebuildWorkerModule } from './modules/gl/books/gl-rebuild.worker.module';
import { FinanceRemindersWorkerModule } from './modules/gl/close/finance-reminders.worker.module';
import { BankStatementWorkerModule } from './modules/bank/statements/bank-statement.worker.module';
import { PayrollWorkerModule } from './modules/payroll/runs/payroll.worker.module';
import { PayslipRenderWorkerModule } from './modules/payroll/payslips/payslip-render.worker.module';
import { ApiClientsWorkerModule } from './platform/api-clients/api-clients.worker.module';
import { AuditWorkerModule } from './platform/audit/audit.worker.module';
import { ConfigModule } from './platform/config/config.module';
import { DbModule } from './platform/db/db.module';
import { EventsModule } from './platform/events/events.module';
import { IntegrationsWorkerModule } from './platform/integrations/integrations.worker.module';
import { DocumentsWorkerModule } from './platform/documents/documents.worker.module';
import { AlertsWorkerModule } from './platform/alerts/alerts.worker.module';
import { NotifyWorkerModule } from './platform/notify/notify.worker.module';
import { WebhooksWorkerModule } from './platform/webhooks/webhooks.worker.module';
import { ObsModule } from './platform/obs/obs.module';
import { QueueModule } from './platform/queue/queue.module';
import { InvariantsWorkerModule } from './platform/queue/invariants.worker.module';
import { MaintenanceWorkerModule } from './platform/queue/maintenance.worker.module';
import { HeartbeatScheduler, SystemProcessor } from './platform/queue/system.processor';
import { UsersWorkerModule } from './platform/users/users.worker.module';
import { BillingDatesWorkerModule } from './modules/sales-orders/billing-dates.worker.module';
import { RemindersWorkerModule } from './modules/receivables/reminders/reminders.worker.module';
import { ContractSigningWorkerModule } from './modules/contracts/esign/contract-signing.worker.module';
import { SignInLogPruneWorkerModule } from './modules/me/sign-in-log-prune.worker.module';
import { FollowUpDueWorkerModule } from './modules/activities/due-notice.worker.module';
import { ContractRenderWorkerModule } from './modules/contracts/render/contract-render.worker.module';
import { WorkerHealth } from './platform/queue/worker-health';
import { EmployeesWorkerModule } from './modules/employees/employees.worker.module';
import { PeopleRetentionWorkerModule } from './modules/people-retention/people-retention.worker.module';
import { AttendanceWorkerModule } from './modules/attendance/attendance.worker.module';
import { PeopleJobsWorkerModule } from './modules/people-retention/people-jobs.worker.module';
import { DeliveryNoteRenderWorkerModule } from './modules/inventory/deliveries/render/delivery-note-render.worker.module';
import { InventoryPortsModule } from './modules/inventory/ports/inventory-ports.module';
import { ReorderWorkerModule } from './modules/inventory/reorder/reorder.worker.module';
import { StockReconcileWorkerModule } from './modules/inventory/stock/stock-reconcile.worker.module';
import { PoAckReminderWorkerModule } from './modules/procurement/orders/acknowledgement/po-ack-reminder.worker.module';
import { StockMatchCoreModule } from './modules/payables/bills/stock-match/stock-match-core.module';

/**
 * The BullMQ worker: no HTTP router, no auth. The processor and the heartbeat schedule live
 * here and not in QueueModule, so the API process never consumes jobs.
 *
 * The P1 kernel follows the same rule: each unit's processors go in its own *WorkerModule, listed
 * here. The HTTP modules (the ones with controllers) are never imported into the worker; a worker
 * module imports the service module it needs (e.g. SettingsModule, which has no worker module).
 */
@Module({
  imports: [
    ConfigModule.forRoot({ service: 'worker' }),
    ObsModule.forRoot({ service: 'worker' }),
    DbModule,
    EventsModule,
    QueueModule,
    MaintenanceWorkerModule,
    InvariantsWorkerModule,
    AuditWorkerModule,
    DocumentsWorkerModule,
    EvidenceWorkerModule,
    NotifyWorkerModule,
    AlertsWorkerModule,
    // P7 X-S04: webhook fan-out and delivery jobs.
    WebhooksWorkerModule,
    UsersWorkerModule,
    // P7 X-S08: marks API clients expired when their expiry passes.
    ApiClientsWorkerModule,
    // P7 X-S06: runs queued integration calls.
    IntegrationsWorkerModule,
    ApprovalsWorkerModule,
    QuotationRenderWorkerModule,
    PurchaseOrderRenderWorkerModule,
    QuotationExpiryWorkerModule,
    InvoiceRenderWorkerModule,
    PortalLoginPolicyWorkerModule,
    VendorKycExpiryJobsModule,
    PaymentPromiseWorkerModule,
    PartyImportExpiryWorkerModule,
    // P7 People lane (H01).
    EmployeesWorkerModule,
    PeopleRetentionWorkerModule,
    AttendanceWorkerModule,
    PeopleJobsWorkerModule,
    // P7 Finance (F00): empty until each unit fills its worker module.
    GlPostWorkerModule,
    GlRebuildWorkerModule,
    FinanceRemindersWorkerModule,
    BankStatementWorkerModule,
    PayrollWorkerModule,
    PayslipRenderWorkerModule,
    // P7 Supply (S00): the ports, and the worker modules each Supply unit fills.
    InventoryPortsModule,
    StockReconcileWorkerModule,
    DeliveryNoteRenderWorkerModule,
    ReorderWorkerModule,
    PoAckReminderWorkerModule,
    // P7 Commercial (C00): empty until C20, C25, C16, C08, C31 and C14 fill them.
    BillingDatesWorkerModule,
    RemindersWorkerModule,
    ContractSigningWorkerModule,
    SignInLogPruneWorkerModule,
    FollowUpDueWorkerModule,
    ContractRenderWorkerModule,
    StockMatchCoreModule,
  ],
  providers: [SystemProcessor, HeartbeatScheduler, WorkerHealth],
})
export class WorkerModule {}
