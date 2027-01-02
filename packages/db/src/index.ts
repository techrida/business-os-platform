// Public API of @bos/db. P1 repositories import everything from here.
export {
  createDb,
  RUNTIME_QUERY_TIMEOUT_MARGIN_MS,
  RUNTIME_STATEMENT_TIMEOUT_MS,
  runtimePoolOptions,
  warmPool,
  type Db,
  type DbHandle,
} from './client.js';
// The LISTEN-only connection for code outside this package (R-88, X-C17 live badge).
export { createListenClient, type ListenClient, type ListenNotification } from './listen-client.js';
// `migrate(url)` is the name the P0 API interface note promises; runMigrations is the same function.
export { MIGRATIONS_FOLDER, runMigrations, runMigrations as migrate } from './migrate.js';
export {
  COUNTERPARTY_COLUMNS,
  DEFAULT_ALLOWLIST,
  ENTITY_FK_EXEMPTIONS,
  TENANCY_COLUMNS,
  TENANT_SCOPED,
  UNIQUE_EXEMPTIONS,
  assertTenancy,
  checkTenancy,
  describeViolations,
  type Queryable,
  type TenancyOptions,
  type TenancyViolation,
} from './check-tenancy.js';
export {
  RLS_PENDING,
  RLS_POLICY_NAME,
  assertRls,
  checkRls,
  describeRlsViolations,
  type RlsOptions,
  type RlsViolation,
} from './check-rls.js';
export {
  scoped,
  type CounterpartyKind,
  type CounterpartyTable,
  type Scope,
  type Scoped,
  type ScopedTable,
} from './scoped.js';
// SQL helpers for tests: a tenant with its default entity, parties, staff and portal users (ADR 0027).
export {
  createCompanyBankAccount,
  createCostCenter,
  createDepartment,
  createExpenseAccount,
  createHiddenStaffUser,
  createParty,
  createPortalUser,
  createStaffUser,
  createTenantWithEntity,
  createTwoTenants,
  type CompanyBankAccountRow,
  type ExpenseAccountRow,
  type FixturePool,
  type Party,
  type TenantWithEntity,
} from './testing/fixtures.js';
export * from './schema/platform.js';
// All tables as one object, e.g. drizzle({ client, schema }) or schema.organizations.
export * as schema from './schema/platform.js';
// Unified party contacts, phones, emails and legacy aliases (0981).
export * from './schema/party-contacts.js';
// Per-unit table files (P1). Placeholders until each unit fills its own file in.
export * from './schema/audit.js';
export * from './schema/identity.js';
export * from './schema/config.js';
export * from './schema/gl-periods.js';
export * from './schema/gl-books.js';
export * from './schema/documents.js';
export * from './schema/notify.js';
export * from './schema/approvals.js';
export * from './schema/memo.js';
export * from './schema/idempotency.js';
export * from './schema/crm.js';
export * from './schema/opportunity-stage-history.js';
export * from './schema/quotations.js';
export * from './schema/ledger.js';
export * from './schema/sales.js';
export * from './schema/invoicing.js';
export * from './schema/payments.js';
export * from './schema/payment-promises.js';
export * from './schema/party-imports.js';
export * from './schema/vendors.js';
export * from './schema/procurement.js';
export * from './schema/procurement-orders.js';
export * from './schema/payables.js';
export * from './schema/cost-centers.js';
export * from './schema/company-accounts.js';
export * from './schema/access-settings.js';
// P5 projects and delivery (0224) and project management work (0225).
export * from './schema/projects.js';
export * from './schema/pm.js';
// P7 Finance (F00): one file per Finance unit, empty until that unit fills it.
export * from './schema/gl.js';
export * from './schema/gl-config.js';
export * from './schema/gl-rules.js';
export * from './schema/gl-runs.js';
export * from './schema/gl-manual.js';
export * from './schema/gl-opening.js';
export * from './schema/gl-close.js';
export * from './schema/gl-reports.js';
export * from './schema/payouts.js';
export * from './schema/payout-batches.js';
export * from './schema/bank.js';
export * from './schema/bank-statements.js';
export * from './schema/bank-reconciliations.js';
export * from './schema/tax.js';
export * from './schema/fx.js';
export * from './schema/assets.js';
export * from './schema/assets-depreciation.js';
export * from './schema/payroll.js';
export * from './schema/payroll-salaries.js';
export * from './schema/payroll-runs.js';

export * from './schema/verification-review.js';

export * from './schema/sales-reference.js';
export * from './schema/events.js';

// P7 People lane (H01 creates the files empty; each People unit fills its own).
export * from './schema/people.js';
export * from './schema/people-structure.js';
export * from './schema/people-retention.js';
export * from './schema/people-documents.js';
export * from './schema/work-calendar.js';
export * from './schema/user-invite-requests.js';
export * from './schema/leave.js';
export * from './schema/leave-requests.js';
export * from './schema/expenses.js';
export * from './schema/expenses-handoffs.js';
export * from './schema/expenses-advances.js';
export * from './schema/attendance.js';
export * from './schema/attendance-checkins.js';
export * from './schema/attendance-shifts.js';
export * from './schema/attendance-days.js';
export * from './schema/attendance-periods.js';
export * from './schema/payroll-inputs.js';
export * from './schema/performance.js';
export * from './schema/performance-reviews.js';
export * from './schema/audit-exports.js';

// P7 Supply (S00 creates the files; each Supply unit fills its own).
export * from './schema/supply-pr-attachments.js';
export * from './schema/supply-delivery-notices.js';
export * from './schema/supply-catalogue.js';
export * from './schema/supply-warehouses.js';
export * from './schema/supply-rfq-attachments.js';
export * from './schema/supply-stock.js';
export * from './schema/supply-po-acknowledgements.js';
export * from './schema/supply-serials.js';
export * from './schema/supply-deliveries.js';
export * from './schema/supply-issues.js';
export * from './schema/supply-transfers.js';
export * from './schema/supply-adjustments.js';
export * from './schema/supply-reorder.js';
export * from './schema/supply-receipt-batches.js';
export * from './schema/supply-counts.js';
export * from './schema/supply-imports.js';
export * from './schema/supply-returns.js';

// Commercial P7 (C00 creates these files empty; the named unit fills each).
export * from './schema/comments.js';
export * from './schema/record-editors.js';
export * from './schema/document-templates.js';
export * from './schema/contracts.js';
export * from './schema/contract-signing.js';
export * from './schema/project-billing-rates.js';
export * from './schema/invoice-time-entries.js';
export * from './schema/sales-order-recurrences.js';
export * from './schema/payment-intended-invoices.js';
export * from './schema/invoice-holds.js';
export * from './schema/invoice-reminders.js';
export * from './schema/user-sign-ins.js';
export * from './schema/report-views.js';

// Webhooks (unit X-S04).
export * from './schema/webhooks.js';
export * from './schema/api-clients.js';
export * from './schema/integrations.js';
export * from './schema/client-quote-requests.js';

// Isolated diagnostics DB (`bos_diag`, UNLOGGED daily-partitioned tables).
export {
  DIAG_CONNECT_TIMEOUT_MS,
  DIAG_READER_MAX_CONNECTIONS,
  DIAG_STATEMENT_TIMEOUT_MS,
  DIAG_WRITER_MAX_CONNECTIONS,
  assertDiagDatabaseUrl,
  createDiagPool,
  type DiagPoolHandle,
} from './diagnostics/client.js';
export { checkDiagDatabase, type DiagCheckResult } from './diagnostics/checks.js';
export { runDiagMigrations } from './diagnostics/migrate.js';
