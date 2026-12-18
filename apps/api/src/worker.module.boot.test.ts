import 'reflect-metadata';

import { Test, type TestingModule } from '@nestjs/testing';
import { ModulesContainer } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it, vi, type MockInstance } from 'vitest';

import { UserMirror } from './platform/users/user-mirror';
import { AlertRuleEvaluator } from './platform/alerts/alert-rules';
import {
  ApiClientsExpiryProcessor,
  ApiClientsExpiryScheduler,
  ApiClientsExpirySweeper,
} from './platform/api-clients/api-clients-expiry.sweeper';
import { IntegrationCallRunner } from './platform/integrations/call-runner';
import {
  IntegrationsProcessor,
  IntegrationsScheduler,
} from './platform/integrations/integrations.processor';
import { WebhookFanout, WebhooksScheduler } from './platform/webhooks/webhooks.fanout';
import { WebhookDrainer } from './platform/webhooks/webhooks.drainer';
import { WebhooksProcessor } from './platform/webhooks/webhooks.processor';
import { AlertsProcessor, AlertsScheduler } from './platform/alerts/alerts.processor';
import { ApprovalsSlaProcessor, ApprovalsSlaScheduler } from './modules/approvals/sla.processor';
import { AttendanceImportExpiryProcessor } from './modules/attendance/import-expiry.sweeper';
import {
  ATTENDANCE_CALC_EVERY_MS,
  AttendanceCalcProcessor,
  AttendanceCalcScheduler,
} from './modules/attendance/days/attendance-calc.processor';
import { AttendanceDaysService } from './modules/attendance/days/attendance-days.service';
import { AttendanceImportsService } from './modules/attendance/imports.service';
import { AttendanceCoreModule } from './modules/attendance/attendance.core.module';
import { AttendanceCorrectionsService } from './modules/attendance/corrections/corrections.service';
import { AttendancePeriodsService } from './modules/attendance/periods/periods.service';
import { CheckinPhotoOwnerPolicy } from './modules/attendance/checkins/checkin-photo.policy';
import {
  CheckinLocationRetentionHandler,
  CheckinPhotoRetentionHandler,
} from './modules/attendance/checkins/checkins.retention';
import { RawPunchesRetentionHandler } from './modules/attendance/raw-logs.retention';
import { EmployeeDocumentsCoreModule } from './modules/employee-documents/employee-documents.core.module';
import { EmployeeDocumentsRetentionHandler } from './modules/employee-documents/employee-documents.retention';
import { EmployeeDocumentsService } from './modules/employee-documents/employee-documents.service';
import { EmployeeFileRetentionHandler } from './modules/employees/employees.retention';
import { EmployeesWorkerModule } from './modules/employees/employees.worker.module';
import { ExpenseApprovalService } from './modules/expenses/approval/expense-approval.service';
import { ExpensePayoutPort } from './modules/expenses/handoffs/expense-payout.port';
import { AdvancesDailySteps } from './modules/expenses/advances/advances.daily';
import { AdvancesService } from './modules/expenses/advances/travel-advances.service';
import { ExpensesCoreModule } from './modules/expenses/expenses.core.module';
import {
  PeopleDailyProcessor,
  PeopleDailyScheduler,
} from './modules/employees/people-daily.processor';
import {
  PeopleRetentionProcessor,
  PeopleRetentionScheduler,
} from './modules/people-retention/retention.processor';
import { DeliveryNoteRenderWorkerModule } from './modules/inventory/deliveries/render/delivery-note-render.worker.module';
import { BankStatementWorkerModule } from './modules/bank/statements/bank-statement.worker.module';
import { GlRebuildWorkerModule } from './modules/gl/books/gl-rebuild.worker.module';
import { FinanceRemindersWorkerModule } from './modules/gl/close/finance-reminders.worker.module';
import { GlPostWorkerModule } from './modules/gl/engine/gl-post.worker.module';
import { PayslipRenderWorkerModule } from './modules/payroll/payslips/payslip-render.worker.module';
import { PayrollWorkerModule } from './modules/payroll/runs/payroll.worker.module';
import { SERIAL_REGISTER_PORT } from './modules/inventory/ports/serial-register.port';
import { STOCK_AVAILABILITY_PORT } from './modules/inventory/ports/stock-availability.port';
import { STOCK_POSTING_PORT } from './modules/inventory/ports/stock-posting.port';
import { STOCK_RECEIVING_PORT } from './modules/inventory/ports/stock-receiving.port';
import { ReorderWorkerModule } from './modules/inventory/reorder/reorder.worker.module';
import { AvailabilityCoreModule } from './modules/inventory/stock/read/availability.core.module';
import { ItemAvailabilityController } from './modules/inventory/stock/read/item-availability.controller';
import { StockAvailabilityAdapter } from './modules/inventory/stock/read/stock-availability.adapter';
import { StockReceivingAdapter } from './modules/inventory/stock/receiving.adapter';
import { StockReadController } from './modules/inventory/stock/read/stock-read.controller';
import { SerialRegisterService } from './modules/inventory/stock/serials/serial-register.service';
import { SerialsCoreModule } from './modules/inventory/stock/serials/serials.core.module';
import { LedgerStockPostingAdapter } from './modules/inventory/stock/stock-posting.adapter';
import {
  StockReconcileProcessor,
  StockReconcileScheduler,
  StockReconcileSweeper,
} from './modules/inventory/stock/stock-reconcile.sweeper';
import { StockReconcileWorkerModule } from './modules/inventory/stock/stock-reconcile.worker.module';
import { PortalLoginPolicyReconciler } from './modules/portal-access/portal-login-policy.reconciler';
import { PortalLoginPolicyWorkerModule } from './modules/portal-access/portal-login-policy.worker.module';
import { PerformanceCyclesService } from './modules/performance/cycles.service';
import { PerformanceCoreModule } from './modules/performance/performance.core.module';
import { PerformanceReviewsRetentionHandler } from './modules/performance/moderation/performance.retention';
import { RetentionService } from './modules/people-retention/retention.service';
import { LeaveCoreModule } from './modules/leave/leave.core.module';
import { PAYROLL_RUN_STATUS_PORT } from './modules/payroll-inputs/payroll-run-status.port';
import { PayrollInputsPort } from './modules/payroll-inputs/payroll-inputs.port';
import { PayrollCalculateProcessor } from './modules/payroll/runs/payroll-calculate.processor';
import { PayrollCalculator } from './modules/payroll/runs/payroll-calculator';
import { PayrollRunStatusService } from './modules/payroll/runs/payroll-run-status.service';
import {
  PayslipRenderProcessor,
  PayslipRenderSweeper,
} from './modules/payroll/payslips/payslip-render.sweeper';
import { PayrollRegistersService } from './modules/payroll-inputs/registers.service';
import { LeaveEvidenceRetentionHandler } from './modules/leave/requests/leave-requests.retention';
import { LeaveRequestsService } from './modules/leave/requests/leave-requests.service';
import { LeaveRequestsController } from './modules/leave/requests/leave-requests.controller';
import {
  PoAckReminderProcessor,
  PoAckReminderScheduler,
  PoAckReminderSweeper,
} from './modules/procurement/orders/acknowledgement/po-ack-reminder.sweeper';
import { PoAckReminderWorkerModule } from './modules/procurement/orders/acknowledgement/po-ack-reminder.worker.module';
import {
  QuotationExpiryProcessor,
  QuotationExpiryScheduler,
  QuotationExpirySweeper,
} from './modules/quotations/expiry/quotation-expiry.sweeper';
import { QuotationExpiryWorkerModule } from './modules/quotations/expiry/quotation-expiry.worker.module';
import { QUOTATION_OWNER_TYPE } from './modules/quotations/quotation-owner.policy';
import { QuotationRenderSweeper } from './modules/quotations/render/quotation-render.sweeper';
import { QuotationRenderWorkerModule } from './modules/quotations/render/quotation-render.worker.module';
import {
  PaymentPromiseProcessor,
  PaymentPromiseScheduler,
  PaymentPromiseSweeper,
} from './modules/receivables/promises/payment-promise.sweeper';
import type { DocumentOwnerPolicy } from './platform/documents/documents.ports';
import { DocumentsService } from './platform/documents/documents.service';
import {
  DocumentRenderProcessor,
  DocumentRenderScheduler,
} from './platform/render/document-render.processor';
import { DocumentRenderRegistry } from './platform/render/document-render.registry';
import { FollowUpDueWorkerModule } from './modules/activities/due-notice.worker.module';
import { ContractSigningWorkerModule } from './modules/contracts/esign/contract-signing.worker.module';
import { ContractRenderWorkerModule } from './modules/contracts/render/contract-render.worker.module';
import { SignInLogPruneWorkerModule } from './modules/me/sign-in-log-prune.worker.module';
import {
  SignInLogPruneProcessor,
  SignInLogPruneScheduler,
  SignInLogPruneSweeper,
} from './modules/me/sign-in-log-prune.sweeper';
import { RemindersWorkerModule } from './modules/receivables/reminders/reminders.worker.module';
import { BillingDatesWorkerModule } from './modules/sales-orders/billing-dates.worker.module';
import {
  FinanceRemindersProcessor,
  FinanceRemindersScheduler,
  FinanceRemindersSweeper,
} from './modules/gl/close/finance-reminders.sweeper';
import { OutboxDrainer } from './platform/notify/outbox.drainer';
import { OutboxDrainScheduler, OutboxProcessor } from './platform/notify/outbox.processor';
import {
  PartyImportExpiryProcessor,
  PartyImportExpiryScheduler,
  PartyImportExpirySweeper,
} from './modules/party-imports/party-import-expiry.sweeper';
import { UserLocks } from './platform/users/user-locks';
import { UsersProcessor } from './platform/users/users.processor';
import { InvariantsRunner, InvariantsScheduler } from './platform/queue/invariants.runner';
import {
  MaintenanceProcessor,
  MaintenanceScheduler,
  MaintenanceSweeper,
} from './platform/queue/maintenance.sweeper';

// WorkerModule boot check. The worker-only modules (render sweeper, quotation expiry, approvals SLA,
// notify outbox) are imported by nothing but WorkerModule, so no other test compiles them and a missing or
// mis-scoped provider there would only show up when the worker process starts. This compiles the real
// graph, with the real ConfigModule, DbModule and QueueModule.
//
// compile() instantiates providers but never calls init(): no BullMQ worker starts polling, no scheduler
// enqueues its repeatable job, the lazy pg pool opens no connection. The URLs point at a closed port.
// The one lifecycle hook the test calls by hand is QuotationRenderWorkerModule.onModuleInit, because that is
// where the quotation_version document owner gets registered.
describe('WorkerModule boot (DI graph)', () => {
  let moduleRef: TestingModule;
  let WorkerModule: typeof import('./worker.module').WorkerModule;
  let userMirrorShutdown: MockInstance | undefined;

  beforeAll(async () => {
    // ConfigModule.forRoot() reads process.env when worker.module is evaluated, so set it first.
    Object.assign(process.env, {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
      VALKEY_URL: 'redis://127.0.0.1:1',
      GOTENBERG_URL: 'http://127.0.0.1:1',
      FILES_ROOT: 'worker-boot-test-files',
    });
    ({ WorkerModule } = await import('./worker.module'));
    userMirrorShutdown = vi
      .spyOn(UserMirror.prototype, 'onApplicationShutdown')
      .mockResolvedValue(undefined);
    moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
  }, 60_000);

  afterAll(async () => {
    if (moduleRef) {
      await moduleRef.close();
      expect(userMirrorShutdown).toHaveBeenCalledTimes(1);
    }
    userMirrorShutdown?.mockRestore();
  });

  it('resolves UserMirror so closing the worker frees identity leases', () => {
    expect(moduleRef.get(UserMirror, { strict: false })).toBeInstanceOf(UserMirror);
  });

  it('compiles and resolves the document render processor, scheduler and registry', () => {
    expect(moduleRef.get(QuotationRenderSweeper, { strict: false })).toBeInstanceOf(
      QuotationRenderSweeper,
    );
    expect(moduleRef.get(DocumentRenderProcessor, { strict: false })).toBeInstanceOf(
      DocumentRenderProcessor,
    );
    expect(moduleRef.get(DocumentRenderScheduler, { strict: false })).toBeInstanceOf(
      DocumentRenderScheduler,
    );
    expect(moduleRef.get(DocumentRenderRegistry, { strict: false })).toBeInstanceOf(
      DocumentRenderRegistry,
    );
  });

  it('resolves the attendance calculation processor and scheduler', () => {
    expect(moduleRef.get(AttendanceCalcProcessor, { strict: false })).toBeInstanceOf(
      AttendanceCalcProcessor,
    );
    expect(moduleRef.get(AttendanceCalcScheduler, { strict: false })).toBeInstanceOf(
      AttendanceCalcScheduler,
    );
    expect(moduleRef.get(AttendanceDaysService, { strict: false })).toBeInstanceOf(
      AttendanceDaysService,
    );
    expect(moduleRef.get(AttendancePeriodsService, { strict: false })).toBeInstanceOf(
      AttendancePeriodsService,
    );
    expect(() => moduleRef.get(AttendanceCorrectionsService, { strict: false })).toThrow();
    expect(ATTENDANCE_CALC_EVERY_MS).toBe(900_000);
  });

  it('resolves the PO acknowledgement reminder sweeper, processor and scheduler', () => {
    expect(moduleRef.get(PoAckReminderSweeper, { strict: false })).toBeInstanceOf(
      PoAckReminderSweeper,
    );
    expect(moduleRef.get(PoAckReminderProcessor, { strict: false })).toBeInstanceOf(
      PoAckReminderProcessor,
    );
    expect(moduleRef.get(PoAckReminderScheduler, { strict: false })).toBeInstanceOf(
      PoAckReminderScheduler,
    );
    expect(moduleRef.get(PoAckReminderWorkerModule, { strict: false })).toBeInstanceOf(
      PoAckReminderWorkerModule,
    );
  });

  it('resolves the api-clients expiry job', () => {
    expect(moduleRef.get(ApiClientsExpirySweeper, { strict: false })).toBeInstanceOf(
      ApiClientsExpirySweeper,
    );
    expect(moduleRef.get(ApiClientsExpiryProcessor, { strict: false })).toBeInstanceOf(
      ApiClientsExpiryProcessor,
    );
    expect(moduleRef.get(ApiClientsExpiryScheduler, { strict: false })).toBeInstanceOf(
      ApiClientsExpiryScheduler,
    );
  });

  it('resolves the integrations job', () => {
    expect(moduleRef.get(IntegrationCallRunner, { strict: false })).toBeInstanceOf(
      IntegrationCallRunner,
    );
    expect(moduleRef.get(IntegrationsProcessor, { strict: false })).toBeInstanceOf(
      IntegrationsProcessor,
    );
    expect(moduleRef.get(IntegrationsScheduler, { strict: false })).toBeInstanceOf(
      IntegrationsScheduler,
    );
  });

  it('resolves the webhook fan-out, drainer, processor and scheduler', () => {
    expect(moduleRef.get(WebhookFanout, { strict: false })).toBeInstanceOf(WebhookFanout);
    expect(moduleRef.get(WebhookDrainer, { strict: false })).toBeInstanceOf(WebhookDrainer);
    expect(moduleRef.get(WebhooksProcessor, { strict: false })).toBeInstanceOf(WebhooksProcessor);
    expect(moduleRef.get(WebhooksScheduler, { strict: false })).toBeInstanceOf(WebhooksScheduler);
  });

  it('resolves the quotation expiry sweeper, processor and scheduler', () => {
    expect(moduleRef.get(QuotationExpirySweeper, { strict: false })).toBeInstanceOf(
      QuotationExpirySweeper,
    );
    expect(moduleRef.get(QuotationExpiryProcessor, { strict: false })).toBeInstanceOf(
      QuotationExpiryProcessor,
    );
    expect(moduleRef.get(QuotationExpiryScheduler, { strict: false })).toBeInstanceOf(
      QuotationExpiryScheduler,
    );
    // The module class itself is a provider too: it only exists if the module's imports resolved.
    expect(moduleRef.get(QuotationExpiryWorkerModule, { strict: false })).toBeInstanceOf(
      QuotationExpiryWorkerModule,
    );
  });

  it('compiles and resolves the maintenance sweeper, processor and scheduler', () => {
    expect(moduleRef.get(MaintenanceSweeper, { strict: false })).toBeInstanceOf(MaintenanceSweeper);
    expect(moduleRef.get(MaintenanceProcessor, { strict: false })).toBeInstanceOf(
      MaintenanceProcessor,
    );
    expect(moduleRef.get(MaintenanceScheduler, { strict: false })).toBeInstanceOf(
      MaintenanceScheduler,
    );
  });

  it('resolves the invariants runner and scheduler', () => {
    expect(moduleRef.get(InvariantsRunner, { strict: false })).toBeInstanceOf(InvariantsRunner);
    expect(moduleRef.get(InvariantsScheduler, { strict: false })).toBeInstanceOf(
      InvariantsScheduler,
    );
  });

  it('resolves the payment-promise sweeper, processor and scheduler', () => {
    expect(moduleRef.get(PaymentPromiseSweeper, { strict: false })).toBeInstanceOf(
      PaymentPromiseSweeper,
    );
    expect(moduleRef.get(PaymentPromiseProcessor, { strict: false })).toBeInstanceOf(
      PaymentPromiseProcessor,
    );
    expect(moduleRef.get(PaymentPromiseScheduler, { strict: false })).toBeInstanceOf(
      PaymentPromiseScheduler,
    );
  });

  it('resolves the party import expiry sweeper, processor and scheduler', () => {
    expect(moduleRef.get(PartyImportExpirySweeper, { strict: false })).toBeInstanceOf(
      PartyImportExpirySweeper,
    );
    expect(moduleRef.get(PartyImportExpiryProcessor, { strict: false })).toBeInstanceOf(
      PartyImportExpiryProcessor,
    );
    expect(moduleRef.get(PartyImportExpiryScheduler, { strict: false })).toBeInstanceOf(
      PartyImportExpiryScheduler,
    );
  });

  // P7 H17 (R-10): the worker loads the controller-free AttendanceCoreModule, never AttendanceModule, so the expiry
  // processor and the raw-punch retention handler resolve while the API-only import service is absent.
  it('the worker resolves the attendance import expiry and raw-punch retention', () => {
    expect(moduleRef.get(AttendanceImportExpiryProcessor, { strict: false })).toBeInstanceOf(
      AttendanceImportExpiryProcessor,
    );
    expect(moduleRef.get(RawPunchesRetentionHandler, { strict: false })).toBeInstanceOf(
      RawPunchesRetentionHandler,
    );
    expect(() => moduleRef.get(AttendanceImportsService, { strict: false })).toThrow();
  });

  it('the worker resolves the check-in retention handlers, without the API-only photo policy', () => {
    expect(moduleRef.get(AttendanceCoreModule, { strict: false })).toBeInstanceOf(
      AttendanceCoreModule,
    );
    expect(moduleRef.get(CheckinPhotoRetentionHandler, { strict: false })).toBeInstanceOf(
      CheckinPhotoRetentionHandler,
    );
    expect(moduleRef.get(CheckinLocationRetentionHandler, { strict: false })).toBeInstanceOf(
      CheckinLocationRetentionHandler,
    );
    expect(() => moduleRef.get(CheckinPhotoOwnerPolicy, { strict: false })).toThrow();
  });

  it('resolves the portal login policy reconciler', () => {
    expect(moduleRef.get(PortalLoginPolicyReconciler, { strict: false })).toBeInstanceOf(
      PortalLoginPolicyReconciler,
    );
    expect(moduleRef.get(PortalLoginPolicyWorkerModule, { strict: false })).toBeInstanceOf(
      PortalLoginPolicyWorkerModule,
    );
  });

  it('resolves the users processor with the timed-lock service (F1-Q4)', () => {
    expect(moduleRef.get(UserLocks, { strict: false })).toBeInstanceOf(UserLocks);
    expect(moduleRef.get(UsersProcessor, { strict: false })).toBeInstanceOf(UsersProcessor);
  });

  it('resolves the approvals SLA processor and scheduler', () => {
    expect(moduleRef.get(ApprovalsSlaProcessor, { strict: false })).toBeInstanceOf(
      ApprovalsSlaProcessor,
    );
    expect(moduleRef.get(ApprovalsSlaScheduler, { strict: false })).toBeInstanceOf(
      ApprovalsSlaScheduler,
    );
  });

  it('resolves the notify outbox drainer, processor and scheduler', () => {
    expect(moduleRef.get(OutboxDrainer, { strict: false })).toBeInstanceOf(OutboxDrainer);
    expect(moduleRef.get(OutboxProcessor, { strict: false })).toBeInstanceOf(OutboxProcessor);
    expect(moduleRef.get(OutboxDrainScheduler, { strict: false })).toBeInstanceOf(
      OutboxDrainScheduler,
    );
  });

  it('gives the render worker module its own DocumentsService, with the quotation_version owner registered', () => {
    const renderModuleRef = moduleRef.select(WorkerModule).select(QuotationRenderWorkerModule);
    const documents = renderModuleRef.get(DocumentsService, { strict: true });
    expect(documents).toBeInstanceOf(DocumentsService);

    // compile() skips lifecycle hooks, so run the one that registers the owner, as init() would.
    renderModuleRef.get(QuotationRenderWorkerModule).onModuleInit();

    // registerOwner refuses a duplicate owner type. That it does here proves the quotation policy
    // landed on this module's DocumentsService, the one the render sweeper calls.
    expect(() => {
      documents.registerOwner({ ownerType: QUOTATION_OWNER_TYPE } as DocumentOwnerPolicy);
    }).toThrow(`document owner type "${QUOTATION_OWNER_TYPE}" is already registered`);
  });

  it('resolves the Supply worker modules and the posting port', () => {
    for (const module of [
      StockReconcileWorkerModule,
      DeliveryNoteRenderWorkerModule,
      ReorderWorkerModule,
      PoAckReminderWorkerModule,
    ]) {
      expect(moduleRef.get(module, { strict: false }), module.name).toBeDefined();
    }
    expect(moduleRef.get(STOCK_POSTING_PORT, { strict: false })).toBeInstanceOf(
      LedgerStockPostingAdapter,
    );
    expect(moduleRef.get(STOCK_RECEIVING_PORT, { strict: false })).toBeInstanceOf(
      StockReceivingAdapter,
    );
  });

  it('resolves the stock reconcile sweeper, processor and scheduler', () => {
    expect(moduleRef.get(StockReconcileSweeper, { strict: false })).toBeInstanceOf(
      StockReconcileSweeper,
    );
    expect(moduleRef.get(StockReconcileProcessor, { strict: false })).toBeInstanceOf(
      StockReconcileProcessor,
    );
    expect(moduleRef.get(StockReconcileScheduler, { strict: false })).toBeInstanceOf(
      StockReconcileScheduler,
    );
  });

  // RESOLUTIONS-R3 R-10: no module the worker compiles, directly or through a global module, has controllers.
  it('compiles no module with controllers', () => {
    const withControllers = [...moduleRef.get(ModulesContainer, { strict: false }).values()]
      .filter((m) => m.controllers.size > 0)
      .map((m) => m.metatype.name);
    expect(withControllers).toEqual([]);
  });

  it('compiles and resolves the alert evaluator, processor and scheduler', () => {
    expect(moduleRef.get(AlertRuleEvaluator, { strict: false })).toBeInstanceOf(AlertRuleEvaluator);
    expect(moduleRef.get(AlertsProcessor, { strict: false })).toBeInstanceOf(AlertsProcessor);
    expect(moduleRef.get(AlertsScheduler, { strict: false })).toBeInstanceOf(AlertsScheduler);
  });

  it('resolves the people.daily processor and scheduler', () => {
    expect(moduleRef.get(PeopleDailyProcessor, { strict: false })).toBeInstanceOf(
      PeopleDailyProcessor,
    );
    expect(moduleRef.get(PeopleDailyScheduler, { strict: false })).toBeInstanceOf(
      PeopleDailyScheduler,
    );
    expect(moduleRef.get(EmployeesWorkerModule, { strict: false })).toBeInstanceOf(
      EmployeesWorkerModule,
    );
  });

  it('resolves the five empty Commercial worker modules', () => {
    for (const workerModule of [
      BillingDatesWorkerModule,
      RemindersWorkerModule,
      ContractSigningWorkerModule,
      FollowUpDueWorkerModule,
      ContractRenderWorkerModule,
    ]) {
      expect(moduleRef.get(workerModule, { strict: false }), workerModule.name).toBeInstanceOf(
        workerModule,
      );
    }
  });

  it('resolves the sign-in log prune sweeper, processor and scheduler', () => {
    expect(moduleRef.get(SignInLogPruneSweeper, { strict: false })).toBeInstanceOf(
      SignInLogPruneSweeper,
    );
    expect(moduleRef.get(SignInLogPruneProcessor, { strict: false })).toBeInstanceOf(
      SignInLogPruneProcessor,
    );
    expect(moduleRef.get(SignInLogPruneScheduler, { strict: false })).toBeInstanceOf(
      SignInLogPruneScheduler,
    );
    expect(moduleRef.get(SignInLogPruneWorkerModule, { strict: false })).toBeInstanceOf(
      SignInLogPruneWorkerModule,
    );
  });

  // P7 S23 (R-12): the global ports module gives the worker the real availability adapter through the
  // controller-free AvailabilityCoreModule, never the stock read routes.
  it('resolves the real availability port in the worker without the stock read controllers', () => {
    expect(moduleRef.get(STOCK_AVAILABILITY_PORT, { strict: false })).toBeInstanceOf(
      StockAvailabilityAdapter,
    );
    const modules = [...moduleRef.get(ModulesContainer, { strict: false }).values()];
    const controllers = modules.flatMap((m) => [...m.controllers.keys()]);
    expect(controllers).not.toContain(StockReadController);
    expect(controllers).not.toContain(ItemAvailabilityController);
    const core = modules.find((m) => m.metatype === AvailabilityCoreModule);
    expect(core).toBeDefined();
    expect(core?.controllers.size).toBe(0);
  });

  it('resolves the people.retention processor and scheduler', () => {
    expect(moduleRef.get(PeopleRetentionProcessor, { strict: false })).toBeInstanceOf(
      PeopleRetentionProcessor,
    );
    expect(moduleRef.get(PeopleRetentionScheduler, { strict: false })).toBeInstanceOf(
      PeopleRetentionScheduler,
    );
    expect(moduleRef.get(EmployeeFileRetentionHandler, { strict: false })).toBeInstanceOf(
      EmployeeFileRetentionHandler,
    );
  });

  it('the worker loads PerformanceCoreModule, not the performance routes', () => {
    const core = moduleRef.get(PerformanceCoreModule, { strict: false });
    expect(core).toBeInstanceOf(PerformanceCoreModule);
    core.onModuleInit();
    const handlers = moduleRef
      .get(RetentionService, { strict: false })
      .handlersFor('performance_reviews');
    expect(handlers).toHaveLength(1);
    expect(handlers[0]).toBeInstanceOf(PerformanceReviewsRetentionHandler);
    expect(handlers[0]?.key).toBe('performance.reviews');
    expect(() => moduleRef.get(PerformanceCyclesService, { strict: false })).toThrow();
  });

  // P7 H07 (R-10): PeopleJobsWorkerModule loads the controller-free EmployeeDocumentsCoreModule for retention and
  // expiry notices, never EmployeeDocumentsModule or EmployeeDocumentsService.
  it('the worker loads EmployeeDocumentsCoreModule and retention handler, not the HTTP service', () => {
    expect(moduleRef.get(EmployeeDocumentsCoreModule, { strict: false })).toBeInstanceOf(
      EmployeeDocumentsCoreModule,
    );
    expect(moduleRef.get(EmployeeDocumentsRetentionHandler, { strict: false })).toBeInstanceOf(
      EmployeeDocumentsRetentionHandler,
    );
    expect(() => moduleRef.get(EmployeeDocumentsService, { strict: false })).toThrow();
  });

  // P7 H15: Finance gets the payout port from the worker-safe expenses core, but the API approval service stays out.
  it('loads the expense payout port without the API approval service', () => {
    expect(moduleRef.get(ExpensePayoutPort, { strict: false })).toBeInstanceOf(ExpensePayoutPort);
    expect(() => moduleRef.get(ExpenseApprovalService, { strict: false })).toThrow();
  });

  it('resolves the travel advance daily steps in the worker without the API service', () => {
    expect(moduleRef.get(ExpensesCoreModule, { strict: false })).toBeInstanceOf(ExpensesCoreModule);
    const advances = moduleRef.get(AdvancesDailySteps, { strict: false });
    expect(advances).toBeInstanceOf(AdvancesDailySteps);
    expect(advances.settlementDue()).toMatchObject({ key: 'advances.settlement_due', order: 70 });
    expect(advances.overdue()).toMatchObject({ key: 'advances.overdue', order: 80 });
    expect(() => moduleRef.get(AdvancesService, { strict: false })).toThrow();
  });

  it('W15 the worker loads LeaveCoreModule and its retention handler, not LeaveModule', () => {
    expect(moduleRef.get(LeaveCoreModule, { strict: false })).toBeInstanceOf(LeaveCoreModule);
    expect(moduleRef.get(LeaveEvidenceRetentionHandler, { strict: false })).toBeInstanceOf(
      LeaveEvidenceRetentionHandler,
    );
    expect(() => moduleRef.get(LeaveRequestsService, { strict: false })).toThrow();
    expect(() => moduleRef.get(LeaveRequestsController, { strict: false })).toThrow();
  });

  // P7 S24 (R-12): the global ports module imports only the controller-free SerialsCoreModule.
  it('resolves the real serial register port in the worker without the serial or batch controllers', () => {
    expect(moduleRef.get(SERIAL_REGISTER_PORT, { strict: false })).toBeInstanceOf(
      SerialRegisterService,
    );
    const compiled = [...moduleRef.get(ModulesContainer, { strict: false }).values()];
    const controllers = compiled.flatMap((m) =>
      [...m.controllers.keys()].map((token) => (typeof token === 'function' ? token.name : '')),
    );
    expect(controllers).not.toContain('SerialsController');
    expect(controllers).not.toContain('BatchesController');
    const core = compiled.find((m) => m.metatype === SerialsCoreModule);
    expect(core).toBeDefined();
    expect(core?.controllers.size).toBe(0);
  });
  // P7 H23 (RESOLUTIONS-R3 R-12): the worker loads PayrollInputsCoreModule's real ports, never the API module.
  it('W11 the worker resolves the real payroll-input ports', () => {
    expect(moduleRef.get(PayrollInputsPort, { strict: false })).toBeInstanceOf(PayrollInputsPort);
    expect(moduleRef.get(PAYROLL_RUN_STATUS_PORT, { strict: false })).toBeInstanceOf(
      PayrollRunStatusService,
    );
    expect(() => moduleRef.get(PayrollRegistersService, { strict: false })).toThrow();
  });

  // P7 F30 (R-10, R-12): the worker resolves the payroll calculator, its processor and People's real ports.
  it('K1 resolves the payroll calculator, its processor and the real People ports', () => {
    expect(moduleRef.get(PayrollCalculator, { strict: false })).toBeInstanceOf(PayrollCalculator);
    expect(moduleRef.get(PayrollCalculateProcessor, { strict: false })).toBeInstanceOf(
      PayrollCalculateProcessor,
    );
    expect(moduleRef.get(PayrollInputsPort, { strict: false })).toBeInstanceOf(PayrollInputsPort);
    expect(moduleRef.get(PAYROLL_RUN_STATUS_PORT, { strict: false })).toBeInstanceOf(
      PayrollRunStatusService,
    );
  });

  // P7 F31: the payslip render worker resolves its sweeper and processor.
  it('resolves the payslip renderer and its processor', () => {
    expect(moduleRef.get(PayslipRenderSweeper, { strict: false })).toBeInstanceOf(
      PayslipRenderSweeper,
    );
    expect(moduleRef.get(PayslipRenderProcessor, { strict: false })).toBeInstanceOf(
      PayslipRenderProcessor,
    );
  });

  // P7 F31: the daily finance reminders resolve in the worker.
  it('resolves the finance reminders sweeper, processor and scheduler', () => {
    expect(moduleRef.get(FinanceRemindersSweeper, { strict: false })).toBeInstanceOf(
      FinanceRemindersSweeper,
    );
    expect(moduleRef.get(FinanceRemindersProcessor, { strict: false })).toBeInstanceOf(
      FinanceRemindersProcessor,
    );
    expect(moduleRef.get(FinanceRemindersScheduler, { strict: false })).toBeInstanceOf(
      FinanceRemindersScheduler,
    );
  });

  // P7 F00: the six Finance worker modules are loaded in WorkerModule.
  it.each([
    ['GlPostWorkerModule', GlPostWorkerModule],
    ['GlRebuildWorkerModule', GlRebuildWorkerModule],
    ['FinanceRemindersWorkerModule', FinanceRemindersWorkerModule],
    ['BankStatementWorkerModule', BankStatementWorkerModule],
    ['PayrollWorkerModule', PayrollWorkerModule],
    ['PayslipRenderWorkerModule', PayslipRenderWorkerModule],
  ] as readonly (readonly [string, new (...args: never[]) => object])[])(
    'loads %s in the worker',
    (_name, Class) => {
      expect(moduleRef.get(Class, { strict: false })).toBeInstanceOf(Class);
    },
  );
});
