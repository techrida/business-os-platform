// Permission vocabulary shared by the API (enforcement) and the workspace (what to show).
// Serves the NFR "authorization is deny-by-default": a route needs one of these strings or it is refused.
import { z } from 'zod';

/**
 * P7 Finance permissions (F00), spread as one block at the end of PERMISSIONS.
 * The payroll keys go to no role but the Founder (card A-11).
 */
export const FINANCE_P7_PERMISSIONS = [
  'gl.account.read',
  'gl.account.write',
  'gl.rules.write',
  'gl.journal.read',
  'gl.report.read',
  'gl.journal.prepare',
  'gl.books.manage',
  'gl.exception.resolve',
  'gl.books.open',
  'gl.period.close',
  'gl.period.post_soft_closed',
  'ap.read',
  'payables.payout.record',
  'payables.payout.confirm',
  'bank.read',
  'bank.entry.record',
  'bank.entry.confirm',
  'bank.statement.import',
  'bank.reconcile',
  'tax.register.read',
  'tax.return.prepare',
  'tax.return.file',
  'fx.revalue',
  'asset.read',
  'asset.write',
  'asset.depreciate',
  'payroll.config.write',
  'payroll.salary.read',
  'payroll.salary.write',
  'payroll.run.read',
  'payroll.run.prepare',
  'payroll.payslip.publish',
  'payroll.payslip.read',
  'payroll.report.read',
  'payroll.payout.read',
] as const;

export const PERMISSIONS = [
  'admin.users.read',
  'admin.users.invite',
  'admin.roles.read',
  'admin.roles.write',
  'admin.settings.write',
  // Narrow company-settings writes split out of admin.settings.write (which stays Founder-only): exchange rates,
  // and the finance settings (tax and numbering keys, number series, the Terms page).
  'settings.fx_rate.write',
  'settings.finance.write',
  'approvals.definitions.read',
  'approvals.definitions.write',
  // Publish a saved workflow draft (F1-Q11, D7): the second person after the editor. Held by Management (and the
  // Founder); the API refuses it to whoever saved that draft.
  'approvals.definitions.publish',
  'approvals.groups.write',
  'approvals.delegations.write',
  'approvals.requests.read',
  'approvals.requests.act',
  'approvals.requests.reroute',
  'documents.upload',
  'documents.read',
  // Set a user's profile picture (U12): scope `own` is "my own picture", scope `all` is "anyone's in the tenant".
  'profile.avatar.write',
  'audit.read',
  // The email delivery log (Settings > Email delivery): see sent and failed emails, and resend a failed one.
  // Founder only by default; migration 0128 adds the Founder rows in tenants that hold role rows.
  'email_delivery.read',
  'email_delivery.resend',
  'memo.create',
  'memo.read',
  'memo.update',
  // P2 sales: CRM, customers, quotations and customer verification (KYB).
  'crm.lead.read',
  'crm.lead.write',
  'crm.opportunity.read',
  'crm.opportunity.write',
  // Reopen a lost lead or opportunity. The grant alone is not enough: the code also requires the Founder or a
  // member at level manager or head, so a staff-level holder cannot reopen.
  'crm.lead.reopen',
  'crm.opportunity.reopen',
  'customer.read',
  'customer.write',
  'customer.merge',
  // Unified multi-role parties (v0.8.0): read and write the partner role. Granted to Founder/Admin and the
  // commercial/procurement roles alongside customers/vendors.
  'partners.read',
  'partners.write',
  // A customer's terms with the acting entity (app.party_accounts): set its credit limit, and change its owner.
  // On/off (`all`). Migration 0150 writes the rows for tenants that already hold role_permissions rows.
  'customers.credit_limit.write',
  'customers.owner.write',
  'quotation.read',
  'quotation.draft',
  'quotation.submit',
  'quotation.send',
  'quotation.record_acceptance',
  'quotation.revise',
  // See the internal cost and margin on a quotation. Without it the API omits those fields.
  'quotation.cost.read',
  'verification.read',
  'verification.review',
  // Customer portal: a customer user reads and answers their own company's quotations.
  'portal.quotation.read',
  'portal.quotation.respond',
  // P3 sales and invoicing: sales orders, invoices, payments and receivables.
  'sales_order.read',
  'sales_order.confirm',
  'sales_order.mark_billable',
  // F1-Q32: release a confirmed order's delivery hold before its advance is paid, with a reason. Who may release a
  // given order is then decided by `mayReleaseDeliveryHold` (@bos/money-rules) against the live NPR threshold.
  'sales_order.delivery_release',
  'invoice.read',
  'invoice.draft',
  'invoice.submit',
  'invoice.issue',
  'invoice.credit_note',
  // K1: the sales VAT register (issued tax invoices, credit and debit notes by issue date) and its CSV export.
  'vat.sales.read',
  'payment.read',
  'payment.record',
  'payment.verify',
  'payment.allocate',
  'ar.read',
  // F1-Q20/F1-Q26: let a deal whose customer is over its credit limit become a sales order, with a reason.
  'credit.override',
  // Customer portal: a customer user reads their own issued invoices and submits proof of payment.
  'portal.invoice.read',
  'portal.payment.submit',
  // P4 purchases and vendor accounts (kept in one block). Approving money is the workflow's job, so
  // none of these approves a bill or a payment; `payables.payment.request` only starts the request.
  'vendor.read',
  'vendor.write',
  'vendor.activate',
  'vendor.bank.propose',
  'vendor.bank.verify',
  'procurement.pr.create',
  'procurement.pr.read',
  'procurement.sourcing',
  'procurement.po.issue',
  'procurement.receipt.confirm',
  'payables.bill.enter',
  'payables.bill.read',
  'payables.payment.request',
  'payables.vat_register.read',
  // Vendor portal: a vendor user reads their own company's orders and bills and submits to the inbox.
  'portal.vendor.read',
  'portal.vendor.submit',
  // P5 projects and delivery (US-204 to US-219), kept in one block. Approving a budget, a change request, a UAT
  // waiver or a timesheet is the workflow's job (approvals.requests.act), so none of these approves.
  // Handover from Sales to delivery (US-204, US-205, D-P5-15).
  'project.handover.read',
  'project.handover.write',
  'project.handover.submit',
  // Accept or return a handover (the Project Manager); a return needs a reason.
  'project.handover.decide',
  // Projects (US-206, US-207, D-P5-01, D-P5-02, D-P5-10, D-P5-15). `project.create` is the audited manual fallback;
  // the usual Draft comes from an accepted handover.
  'project.read',
  'project.create',
  'project.write',
  'project.activate',
  'project.hold',
  'project.reassign_pm',
  // See a project's internal cost, budget margin and labour cost. Without it the API omits those fields.
  'project.cost.read',
  // Budgets: baseline and revisions (US-208, D-P5-09).
  'project.budget.read',
  'project.budget.write',
  'project.budget.submit',
  // Milestones and deliverables (D-P5-06), and completing a project through its closure checklist (US-216).
  'project.milestone.write',
  'project.close',
  // Project management work (US-209, D-P5-04, D-P5-14): work items, states, labels, cycles and saved views.
  'pm.work_item.read',
  'pm.work_item.write',
  // Only the Project Manager assigns; an assignee updates progress and comments on their own items.
  'pm.work_item.assign',
  'pm.work_item.progress',
  'pm.state.write',
  'pm.label.write',
  'pm.cycle.write',
  'pm.view.write',
  // Timesheets (US-210, US-211, D-P5-03, D-P5-11) and effective-dated cost rates (D-P5-07).
  'timesheet.read',
  'timesheet.write',
  'timesheet.submit',
  // See the frozen cost on a timesheet entry. Without it the API omits the cost fields.
  'timesheet.cost.read',
  'cost_rate.read',
  'cost_rate.write',
  // Change requests (US-212 to US-214, D-P5-08). `change_request.apply` makes the controlled sales-order amendment
  // after the request is approved.
  'change_request.read',
  'change_request.create',
  'change_request.assess',
  'change_request.submit',
  'change_request.apply',
  // User acceptance testing (US-215, D-P5-12).
  'uat.read',
  'uat.write',
  'uat.submit',
  'uat.waiver.request',
  // Customer portal (US-217 to US-219, D-P5-13): a customer user reads their own company's projects and works on them.
  'portal.project.read',
  'portal.project.comment',
  'portal.document.upload',
  'portal.change_request.submit',
  // Customer admin only by default: approve a change request, sign off UAT, and manage the company's portal users.
  'portal.change_request.approve',
  'portal.uat.sign_off',
  'portal.users.manage',
  // P7 Platform (X-P10): the audit export, webhooks, connections, API clients and alert settings. Founder only by
  // default: no other role's grants list them. Later lanes append their own blocks after this one.
  'audit.export',
  'integrations.webhooks.read',
  'integrations.webhooks.write',
  'integrations.webhooks.replay',
  'integrations.connections.read',
  'integrations.connections.write',
  'integrations.api_clients.read',
  'integrations.api_clients.write',
  'admin.alerts.write',
  // P7 People (H01; plan names/people/keys.md section 1). Labels and groups in access-catalogue.ts.
  'employee.directory.read',
  'employee.read',
  'employee.write',
  'employee.personal.read',
  'employee.personal.write',
  'employee.identifier.read',
  'employee.bank.read',
  'employee.bank.write',
  'employee.document.read',
  'employee.document.restricted.read',
  'employee.document.write',
  'people.structure.manage',
  'calendar.read',
  'calendar.manage',
  'leave.read',
  'leave.sensitive.read',
  'leave.request',
  'leave.balance.adjust',
  'leave.config.manage',
  'expense.read',
  'expense.claim',
  'expense.config.manage',
  'expense.advance.recover',
  'attendance.read',
  'attendance.checkin',
  'attendance.correct',
  'attendance.location.read',
  'attendance.raw.read',
  'attendance.import',
  'attendance.config.manage',
  'attendance.period.lock',
  'performance.read',
  'performance.respond',
  'performance.manage',
  'payroll_input.read',
  'payroll_input.prepare',
  'payroll_input.lock',
  'payroll_input.manual.approve',
  'people.retention.manage',
  // P7 Finance (F00): FINANCE_P7_PERMISSIONS, appended after the P5, Platform and People blocks.
  ...FINANCE_P7_PERMISSIONS,
  // P7 Supply (S00): catalogue, inventory, procurement reports.
  'catalogue.read',
  'catalogue.write',
  'catalogue.price.write',
  'inventory.stock.read',
  'inventory.cost.read',
  'inventory.warehouse.manage',
  'inventory.stock.move',
  'inventory.delivery.prepare',
  'inventory.delivery.dispatch',
  'inventory.delivery.acknowledge',
  'inventory.return.manage',
  'inventory.adjustment.request',
  'inventory.count.manage',
  'inventory.count.enter',
  'inventory.reorder.manage',
  'inventory.report.read',
  'procurement.report.read',
  // Commercial P7 (C00, names/commercial/keys.md section 1): comments, reports, document templates, contracts,
  // project billing rates, receivables holds and reminders, and contracts in the customer portal.
  'comments.moderate',
  'reports.commercial.read',
  'reports.export',
  'templates.manage',
  'contract.read',
  'contract.draft',
  'contract.submit',
  'contract.send',
  'contract.sign',
  'contract.terminate',
  'portal.contract.read',
  'portal.contract.sign',
  'project.billing_rates.manage',
  'receivables.hold.manage',
  'receivables.reminder.send',
  // Diagnostics (testing telemetry): Founder-only by default, plus runtime operator allowlist.
  'diagnostics.read',
  'diagnostics.portal.read',
  'diagnostics.values.read',
  'diagnostics.export',
  'diagnostics.manage',
] as const;
export const PermissionSchema = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof PermissionSchema>;

/** How far a grant reaches: the user's own records, their department, their customer org, or everything. */
export const SCOPES = ['own', 'department', 'customer_org', 'all'] as const;
export const ScopeSchema = z.enum(SCOPES);
export type Scope = z.infer<typeof ScopeSchema>;

export const ROLE_KEYS = [
  'founder',
  'management',
  'finance',
  'accountant',
  'sales',
  // Created by migration 0083 (D50): creates, reads (own), qualifies and hands off leads; no quotations.
  'marketing',
  'customer_user',
  'vendor_user',
  'pmo',
  'operations_head',
  'procurement',
  // P4 roles (Kuu D03). `receiver` is dropped: receipts go to `warehouse`. PMO stays the `pmo` key.
  'warehouse',
  'operations_officer',
  // P5 (D-P5-13): the customer's own administrator. Manages their company's portal users (through ZITADEL),
  // approves change requests and signs off UAT. `customer_user` views, uploads and submits change requests.
  'customer_admin',
  // P7 (H01, E5-D2): Human Resources. Keeps employee records, leave, attendance and reviews. Its sensitive grants
  // are given by Kuu on production (card A-11), never by a migration.
  'hr',
] as const;
export const RoleKeySchema = z.enum(ROLE_KEYS);
export type RoleKey = z.infer<typeof RoleKeySchema>;

type RoleGrants = Partial<Record<Permission, Scope>>;

/** Founder gets everything at scope `all`; built from PERMISSIONS so a new permission cannot be forgotten. */
const founderGrants: RoleGrants = Object.fromEntries(PERMISSIONS.map((p) => [p, 'all' as const]));

/** Approvers read and act on every request, and read every memo and document. */
const approverGrants: RoleGrants = {
  'approvals.requests.read': 'all',
  'approvals.requests.act': 'all',
  'memo.read': 'all',
  'documents.read': 'all',
};

/**
 * Read every customer, quotation and verification record. Reading is not changing: no write, send or review.
 * Invoicing, the approval chains and PMO verification depend on these reads, so D50 leaves them alone.
 */
const salesRecordsReadAllGrants: RoleGrants = {
  'customer.read': 'all',
  'partners.read': 'all',
  'quotation.read': 'all',
  'verification.read': 'all',
};

/** Read every lead and opportunity (Management, Finance and Accountant; the Founder holds it through PERMISSIONS). Finance and Accountant work across the company (Kuu, 2026-11-20, U20a2-Q4). */
const crmReadAllGrants: RoleGrants = {
  'crm.lead.read': 'all',
  'crm.opportunity.read': 'all',
};

/**
 * PMO starts leads for a Sales owner (D50) and keeps reading what it started. That reach
 * is stored as `own`: own read on leads also covers the leads the caller created, and on leads and opportunities
 * the records the caller holds an activity assignment on (read only). Opportunities follow their lead.
 */
const crmCreatedReadGrants: RoleGrants = {
  'crm.lead.read': 'own',
  'crm.opportunity.read': 'own',
};

/**
 * Creator roles (A2 R1 and C14): they start leads and draft and submit their own quotations. Approving is
 * the workflow's job (an approvals step), so none of these grants approve, send or record acceptance (the Accountant
 * gets record acceptance separately, below).
 */
const salesCreatorGrants: RoleGrants = {
  'crm.lead.write': 'own',
  'quotation.draft': 'own',
  'quotation.submit': 'own',
};

/**
 * Reopen a lost record (K2): every role that writes leads or opportunities holds the matching reopen at the
 * department, so a manager or head reopens the department's lost records. The code also requires level manager or
 * head (or the Founder), so staff in these roles still cannot reopen. Founder gets both through PERMISSIONS.
 */
const leadReopenGrants: RoleGrants = { 'crm.lead.reopen': 'department' };
const opportunityReopenGrants: RoleGrants = { 'crm.opportunity.reopen': 'department' };

/**
 * Company settings slices (K3). Finance changes exchange rates and the finance settings (tax and numbering keys,
 * number series, the Terms page); the Accountant changes the finance settings only. Everything else in company
 * settings stays on admin.settings.write, which only the Founder holds.
 */
const settingsFinanceGrants: RoleGrants = { 'settings.finance.write': 'all' };
const settingsFxRateGrants: RoleGrants = { 'settings.fx_rate.write': 'all' };

/**
 * See the internal unit cost, cost total and margin on a quotation (D29a). The roles that draft or approve
 * quotations hold it; operations_head, procurement, warehouse and the portal roles do not. Founder gets it
 * through PERMISSIONS. Migration 0055 gives it to existing roles that hold `quotation.draft` or
 * `approvals.requests.act`.
 */
const salesCostReadGrants: RoleGrants = { 'quotation.cost.read': 'all' };

// --- P3 sales and invoicing grants (a separate block, so the merge with P4 stays small) ---

/** Read every sales order, invoice, payment and the receivables aging. Reading is not changing. */
const billingReadAllGrants: RoleGrants = {
  'sales_order.read': 'all',
  'invoice.read': 'all',
  'payment.read': 'all',
  'ar.read': 'all',
};

/**
 * The Accountant prepares the money documents: confirms orders, marks schedule lines billable, drafts
 * and submits invoices, and records and allocates payments. The Accountant does not issue, credit or
 * verify: those are Finance (maker-checker, and the verifier must differ from the recorder).
 */
const billingPreparerGrants: RoleGrants = {
  'sales_order.confirm': 'all',
  'sales_order.mark_billable': 'all',
  'invoice.draft': 'all',
  'invoice.submit': 'all',
  'payment.record': 'all',
  'payment.allocate': 'all',
};

/** Finance holds the checker powers: issue an approved invoice, issue a credit or debit note, verify a payment. */
const billingFinanceGrants: RoleGrants = {
  'invoice.issue': 'all',
  'invoice.credit_note': 'all',
  'payment.verify': 'all',
};

/**
 * F1-Q20/F1-Q26: Management and Finance override a deal's credit hold (with a reason, audited). On/off, so `all`.
 * Migration 0104 writes the rows for tenants that already hold role_permissions rows.
 */
const creditOverrideGrants: RoleGrants = { 'credit.override': 'all' };

/**
 * Finance sets a customer's credit limit with the acting entity (not Management); Management changes a customer's
 * owner (not Finance). Founder holds both through PERMISSIONS. On/off, so `all`. Migration 0150 writes the rows for
 * tenants that already hold role_permissions rows.
 */
const customerCreditLimitGrants: RoleGrants = { 'customers.credit_limit.write': 'all' };
const customerOwnerGrants: RoleGrants = { 'customers.owner.write': 'all' };

/**
 * F1-Q32 (R4c1 Q4): Finance, Management and the Founder release a delivery hold (with a reason, audited). The grant
 * lets them ask; the money rule then picks Finance up to the threshold and Management above it (Founder at any
 * amount), never the order's creator. Founder gets it through PERMISSIONS. Migration 0155 writes the rows for
 * tenants that already hold role_permissions rows.
 */
const deliveryReleaseGrants: RoleGrants = { 'sales_order.delivery_release': 'all' };

/**
 * S4-Q2 (Kuu, 2026-11-21): the Accountant confirms the evidence of a portal acceptance, so the pending-evidence notice
 * it receives can be acted on. Staff confirmation uses `quotation.record_acceptance` on the quotation, so the same
 * grant also lets the Accountant record a customer's accept or reject on a Sent quotation. At `all`: the Accountant
 * works across the acting entity and owns no quotation, so `own` would reach nothing. Sending, revising and the PDF
 * retry stay on `quotation.send` and `quotation.revise`, which the Accountant does not hold. Migration 0178 writes the
 * row for tenants that already hold role_permissions rows.
 */
const accountantRecordAcceptanceGrants: RoleGrants = { 'quotation.record_acceptance': 'all' };

/**
 * Every staff and portal role sets its own profile picture (U12, PROD-U45). Founder holds it at `all` through
 * PERMISSIONS, and so may set anyone's; no other default role holds `admin.users.invite`. Migration 0053 gives
 * existing staff roles `own`, and `all` to founder and to any role that holds `admin.users.invite`; 0239 gives the
 * portal roles `own`.
 */
const ownProfileGrants: RoleGrants = { 'profile.avatar.write': 'own' };

/** What every internal user who is not an approver may do in the kernel: their own memos, documents and requests. */
const staffBaseGrants: RoleGrants = {
  ...ownProfileGrants,
  'memo.create': 'own',
  'memo.update': 'own',
  'memo.read': 'own',
  'documents.upload': 'own',
  'documents.read': 'own',
  'approvals.requests.read': 'own',
};

// P4 grants, kept apart from the P1 and P2 constants so a parallel edit merges cleanly. Procurement,
// warehouse and operations_officer hold no `approvals.requests.act`, `payables.payment.request`,
// `payables.bill.enter`, `vendor.bank.verify` or `vendor.activate` (D03, AD5, AD9). They do hold
// `vendor.bank.propose` (procurement only): the proposer is never the verifier.

/** Any internal user who raises requests: they create purchase requests and read their own. */
const prRequesterGrants: RoleGrants = {
  'procurement.pr.create': 'own',
  'procurement.pr.read': 'own',
};
const p4ProcurementGrants: RoleGrants = {
  ...prRequesterGrants,
  'procurement.pr.read': 'all',
  'procurement.sourcing': 'all',
  'procurement.po.issue': 'all',
  'vendor.read': 'all',
  'vendor.write': 'all',
  'partners.read': 'all',
  'partners.write': 'all',
  // Maker side of the bank-account maker-checker (AD9): procurement proposes, finance verifies.
  'vendor.bank.propose': 'all',
  // K3b: procurement opens and submits a vendor's KYB case (vendor.write), so it must also see it. Reading only:
  // no verification.review, so procurement never decides the case it prepared.
  'verification.read': 'all',
};
const p4WarehouseGrants: RoleGrants = { 'procurement.receipt.confirm': 'all' };
/** P7 Supply default grants (names/supply/keys.md 1.2). Migration 0360 seeds the same pairs. No role gains approvals.requests.act. */
const p7SupplyManagementGrants: RoleGrants = {
  'catalogue.read': 'all',
  'catalogue.price.write': 'all',
  'inventory.stock.read': 'all',
  'inventory.cost.read': 'all',
  'inventory.report.read': 'all',
  'procurement.report.read': 'all',
};
const p7SupplyFinanceGrants: RoleGrants = {
  'catalogue.read': 'all',
  'catalogue.write': 'all',
  'catalogue.price.write': 'all',
  'inventory.stock.read': 'all',
  'inventory.cost.read': 'all',
  'inventory.report.read': 'all',
  'procurement.report.read': 'all',
};
const p7SupplyAccountantGrants: RoleGrants = {
  'catalogue.read': 'all',
  'catalogue.write': 'all',
  'inventory.stock.read': 'all',
  'inventory.cost.read': 'all',
  'inventory.adjustment.request': 'all',
  'inventory.count.manage': 'all',
  'inventory.report.read': 'all',
  'procurement.report.read': 'all',
};
const p7SupplySalesGrants: RoleGrants = {
  'catalogue.read': 'all',
  'inventory.stock.read': 'all',
  'inventory.return.manage': 'all',
};
const p7SupplyMarketingGrants: RoleGrants = {
  'catalogue.read': 'all',
};
const p7SupplyPmoGrants: RoleGrants = {
  'catalogue.read': 'all',
  'inventory.stock.read': 'all',
  'inventory.delivery.prepare': 'all',
  'inventory.delivery.acknowledge': 'all',
  'inventory.return.manage': 'all',
};
const p7SupplyOperationsHeadGrants: RoleGrants = {
  'catalogue.read': 'all',
  'inventory.stock.read': 'all',
  'inventory.cost.read': 'all',
  'inventory.warehouse.manage': 'all',
  'inventory.count.manage': 'all',
  'inventory.report.read': 'all',
  'procurement.report.read': 'all',
};
const p7SupplyProcurementGrants: RoleGrants = {
  'catalogue.read': 'all',
  'catalogue.write': 'all',
  'inventory.stock.read': 'all',
  'inventory.return.manage': 'all',
  'inventory.reorder.manage': 'all',
  'inventory.report.read': 'all',
  'procurement.report.read': 'all',
};
const p7SupplyWarehouseGrants: RoleGrants = {
  'catalogue.read': 'all',
  'inventory.stock.read': 'all',
  'inventory.stock.move': 'all',
  'inventory.delivery.prepare': 'all',
  'inventory.delivery.dispatch': 'all',
  'inventory.delivery.acknowledge': 'all',
  'inventory.count.enter': 'all',
  'inventory.reorder.manage': 'all',
  'inventory.report.read': 'all',
};
const p7SupplyOperationsOfficerGrants: RoleGrants = {
  'catalogue.read': 'all',
  'inventory.stock.read': 'all',
  'inventory.delivery.prepare': 'all',
};
const p7SupplyHrGrants: RoleGrants = {
  'catalogue.read': 'all',
};
/** K1: Finance and Accountant read the sales VAT register; the Founder holds every permission. Migration 0175 seeds rows. */
const salesVatRegisterGrants: RoleGrants = { 'vat.sales.read': 'all' };
const p4AccountantGrants: RoleGrants = {
  'payables.bill.enter': 'all',
  'payables.bill.read': 'all',
  'payables.vat_register.read': 'all',
  'vendor.read': 'all',
};
const p4FinanceGrants: RoleGrants = {
  'vendor.bank.verify': 'all',
  'payables.payment.request': 'all',
  'payables.bill.read': 'all',
  'payables.vat_register.read': 'all',
  'vendor.read': 'all',
};
/** Vendor users see only rows naming their own party (`customer_org` already covers vendor callers in can.ts). */
const p4VendorUserGrants: RoleGrants = {
  'portal.vendor.read': 'customer_org',
  'portal.vendor.submit': 'customer_org',
};

// P5 grants (US-204 to US-219), kept apart from the earlier blocks so a parallel edit merges cleanly. Approving a
// budget, a change request, a UAT waiver or a timesheet stays with the workflow (approvals.requests.act).

/**
 * Every internal user works on projects as a team member: they read the projects they belong to, read and update
 * the work items given to them, and record and submit their own time (US-209, US-210). `own` on a project is a
 * project they manage or are on the team of; on a work item, one assigned to them.
 */
const projectMemberGrants: RoleGrants = {
  'project.read': 'own',
  'pm.work_item.read': 'own',
  'pm.work_item.progress': 'own',
  'timesheet.read': 'own',
  'timesheet.write': 'own',
  'timesheet.submit': 'own',
};

/**
 * What a Project Manager does on a project (US-205, US-207 to US-209, US-213, US-215, US-216, D-P5-10). PMO and the
 * Operations Head hold it at `all`; the API also checks that the caller is the project's Project Manager where the
 * story says so (only the PM assigns, accepts a handover, activates).
 */
const projectManagerGrants: RoleGrants = {
  'project.handover.read': 'all',
  'project.handover.decide': 'all',
  'project.read': 'all',
  'project.write': 'all',
  'project.activate': 'all',
  'project.hold': 'all',
  'project.budget.read': 'all',
  'project.budget.write': 'all',
  'project.budget.submit': 'all',
  'project.milestone.write': 'all',
  'project.close': 'all',
  'pm.work_item.read': 'all',
  'pm.work_item.write': 'all',
  'pm.work_item.assign': 'all',
  'pm.work_item.progress': 'all',
  'pm.state.write': 'all',
  'pm.label.write': 'all',
  'pm.cycle.write': 'all',
  'pm.view.write': 'all',
  'change_request.read': 'all',
  'change_request.create': 'all',
  'change_request.assess': 'all',
  'change_request.submit': 'all',
  'uat.read': 'all',
  'uat.write': 'all',
  'uat.submit': 'all',
  'uat.waiver.request': 'all',
};

/** Sales prepares the handover of its own deals (US-204). PMO holds the same at `all`. */
const handoverPreparerGrants: RoleGrants = {
  'project.handover.read': 'own',
  'project.handover.write': 'own',
  'project.handover.submit': 'own',
};

/**
 * Founder, Management and PMO create a project by hand (D-P5-01, audited) and hand it to another Project Manager
 * (D-P5-15). The Founder holds both through PERMISSIONS.
 */
const projectAdminGrants: RoleGrants = {
  'project.create': 'all',
  'project.reassign_pm': 'all',
};

/** Read every project, its budgets, change requests and UAT (Management, Finance, Accountant). */
const projectReadAllGrants: RoleGrants = {
  'project.handover.read': 'all',
  'project.read': 'all',
  'project.budget.read': 'all',
  'pm.work_item.read': 'all',
  'change_request.read': 'all',
  'uat.read': 'all',
};

/**
 * Labour cost (D-P5-07): Finance and Management manage the effective-dated rate cards and see the frozen cost on
 * timesheets and the project's cost and margin. Every timesheet is readable to them.
 */
const projectCostGrants: RoleGrants = {
  'project.cost.read': 'all',
  'timesheet.read': 'all',
  'timesheet.cost.read': 'all',
  'cost_rate.read': 'all',
  'cost_rate.write': 'all',
};

/** The Accountant and Finance make the controlled sales-order amendment of an approved change request (D-P5-08). */
const changeRequestApplyGrants: RoleGrants = { 'change_request.apply': 'all' };

/** Customer portal users read their company's projects, comment, upload, and submit change requests (D-P5-13). */
const portalProjectUserGrants: RoleGrants = {
  'portal.project.read': 'customer_org',
  'portal.project.comment': 'customer_org',
  'portal.document.upload': 'customer_org',
  'portal.change_request.submit': 'customer_org',
};

/** The customer admin also approves change requests, signs off UAT and manages its company's users (D-P5-13). */
const portalProjectAdminGrants: RoleGrants = {
  'portal.change_request.approve': 'customer_org',
  'portal.uat.sign_off': 'customer_org',
  'portal.users.manage': 'customer_org',
};

/** What every customer portal user holds before P5 (quotations, invoices, payment proofs). */
const customerPortalBaseGrants: RoleGrants = {
  'portal.quotation.read': 'customer_org',
  'portal.quotation.respond': 'customer_org',
  'portal.invoice.read': 'customer_org',
  'portal.payment.submit': 'customer_org',
};

/** Commercial P7 grants (C00, names/commercial/keys.md section 1; card A-23). One constant per role. */
const p7CommercialManagementGrants: RoleGrants = {
  'comments.moderate': 'all',
  'reports.commercial.read': 'all',
  'reports.export': 'all',
  // no 'templates.manage': only the Founder picks document templates (RESOLUTIONS-R3 R-64)
  'contract.read': 'all',
  'contract.draft': 'all',
  'contract.submit': 'all',
  'contract.send': 'all',
  'contract.sign': 'all',
  'contract.terminate': 'all',
  'project.billing_rates.manage': 'all',
};
const p7CommercialFinanceGrants: RoleGrants = {
  'reports.commercial.read': 'all',
  'reports.export': 'all',
  'contract.read': 'all',
  'project.billing_rates.manage': 'all',
  'receivables.hold.manage': 'all',
  'receivables.reminder.send': 'all',
};
const p7CommercialAccountantGrants: RoleGrants = {
  'reports.commercial.read': 'all',
  'contract.read': 'all',
  'receivables.hold.manage': 'all',
  'receivables.reminder.send': 'all',
};
const p7CommercialSalesGrants: RoleGrants = {
  'reports.commercial.read': 'own',
  'contract.read': 'own',
  'contract.draft': 'own',
  'contract.submit': 'own',
  'contract.send': 'own',
};
const p7CommercialMarketingGrants: RoleGrants = { 'reports.commercial.read': 'own' };
const p7CommercialPmoGrants: RoleGrants = {
  'contract.read': 'all',
  'contract.draft': 'all',
  'contract.submit': 'all',
  'contract.send': 'all',
};
const p7CommercialOperationsHeadGrants: RoleGrants = { 'contract.read': 'all' };
const p7CommercialCustomerUserGrants: RoleGrants = { 'portal.contract.read': 'customer_org' };
const p7CommercialCustomerAdminGrants: RoleGrants = {
  'portal.contract.read': 'customer_org',
  'portal.contract.sign': 'customer_org',
};

/**
 * P7 People (H01): what every staff member does for themselves. `own` reaches only the person's own employee
 * record; the directory and the work calendar are open to every staff member.
 */
const peopleSelfServiceGrants: RoleGrants = {
  'employee.directory.read': 'all',
  'employee.read': 'own',
  'employee.personal.read': 'own',
  'employee.personal.write': 'own',
  'employee.identifier.read': 'own',
  'employee.bank.read': 'own',
  'employee.document.read': 'own',
  'calendar.read': 'all',
  'leave.read': 'own',
  'leave.sensitive.read': 'own',
  'leave.request': 'own',
  'expense.read': 'own',
  'expense.claim': 'own',
  'attendance.read': 'own',
  'attendance.checkin': 'own',
  'attendance.correct': 'own',
  'attendance.location.read': 'own',
  'performance.read': 'own',
  'performance.respond': 'own',
};

/** P7 People (H01): HR sets up the calendar, the leave types and attendance. */
const peopleHrConfigGrants: RoleGrants = {
  'calendar.manage': 'all',
  'leave.config.manage': 'all',
  'attendance.config.manage': 'all',
};

/** P7 People (H01): Finance and the Operations Head may keep the holiday list too. */
const peopleCalendarManageGrants: RoleGrants = { 'calendar.manage': 'all' };

/** P7 People (H01): Finance owns expense categories, limits and bands. */
const peopleExpenseConfigGrants: RoleGrants = { 'expense.config.manage': 'all' };

/** P7 Finance keys the finance role holds by default (F00, finance/keys.md 1a). */
const financeP7FinanceGrants: RoleGrants = {
  'gl.account.read': 'all',
  'gl.account.write': 'all',
  'gl.rules.write': 'all',
  'gl.journal.read': 'all',
  'gl.report.read': 'all',
  'gl.journal.prepare': 'all',
  'gl.books.manage': 'all',
  'gl.exception.resolve': 'all',
  'gl.period.close': 'all',
  'gl.period.post_soft_closed': 'all',
  'ap.read': 'all',
  'payables.payout.record': 'all',
  'payables.payout.confirm': 'all',
  'bank.read': 'all',
  'bank.entry.record': 'all',
  'bank.entry.confirm': 'all',
  'bank.statement.import': 'all',
  'bank.reconcile': 'all',
  'tax.register.read': 'all',
  'tax.return.prepare': 'all',
  'tax.return.file': 'all',
  'fx.revalue': 'all',
  'asset.read': 'all',
  'asset.write': 'all',
  'asset.depreciate': 'all',
};
/** P7 Finance keys the accountant role holds by default (F00, finance/keys.md 1a). */
const financeP7AccountantGrants: RoleGrants = {
  'gl.account.read': 'all',
  'gl.account.write': 'all',
  'gl.rules.write': 'all',
  'gl.journal.read': 'all',
  'gl.report.read': 'all',
  'gl.journal.prepare': 'all',
  'ap.read': 'all',
  'payables.payout.record': 'all',
  'bank.read': 'all',
  'bank.entry.record': 'all',
  'bank.statement.import': 'all',
  'bank.reconcile': 'all',
  'tax.register.read': 'all',
  'tax.return.prepare': 'all',
  'asset.read': 'all',
  'asset.write': 'all',
};
/** P7 Finance keys the management role holds by default (F00, finance/keys.md 1a). */
const financeP7ManagementGrants: RoleGrants = {
  'gl.account.read': 'all',
  'gl.journal.read': 'all',
  'gl.report.read': 'all',
  'ap.read': 'all',
};
/** P7 Finance keys the operations_head role holds by default (F00, finance/keys.md 1a). */
const financeP7OperationsHeadGrants: RoleGrants = {
  'asset.read': 'all',
};
/** Every staff role but the Founder sees its own payslips (F00). The Founder holds every key at `all`. */
const financeP7OwnPayslipGrants: RoleGrants = {
  'payroll.payslip.read': 'own',
};

/**
 * What each role may do before an admin edits `app.role_permissions`. The seed copies this into
 * the table, so the table (not this constant) is the live truth at runtime.
 */
export const DEFAULT_ROLE_PERMISSIONS: Record<RoleKey, RoleGrants> = {
  founder: founderGrants,
  management: {
    ...ownProfileGrants,
    ...approverGrants,
    // Management seconds workflow changes (F1-Q11): it sees the drafts and publishes one another person saved.
    'approvals.definitions.read': 'all',
    'approvals.definitions.publish': 'all',
    ...crmReadAllGrants,
    ...salesRecordsReadAllGrants,
    ...salesCostReadGrants,
    ...billingReadAllGrants,
    ...creditOverrideGrants,
    ...customerOwnerGrants,
    ...deliveryReleaseGrants,
    ...projectMemberGrants,
    ...projectReadAllGrants,
    ...projectCostGrants,
    ...projectAdminGrants,
    ...peopleSelfServiceGrants,
    ...financeP7ManagementGrants,
    ...financeP7OwnPayslipGrants,
    ...p7SupplyManagementGrants,
    ...p7CommercialManagementGrants,
  },
  finance: {
    ...ownProfileGrants,
    ...approverGrants,
    'audit.read': 'all',
    ...crmReadAllGrants,
    ...salesRecordsReadAllGrants,
    ...salesCreatorGrants,
    ...salesCostReadGrants,
    ...billingReadAllGrants,
    ...billingPreparerGrants,
    ...billingFinanceGrants,
    ...creditOverrideGrants,
    ...customerCreditLimitGrants,
    ...deliveryReleaseGrants,
    ...p4FinanceGrants,
    ...salesVatRegisterGrants,
    ...leadReopenGrants,
    ...settingsFinanceGrants,
    ...settingsFxRateGrants,
    ...projectMemberGrants,
    ...projectReadAllGrants,
    ...projectCostGrants,
    ...changeRequestApplyGrants,
    ...peopleSelfServiceGrants,
    ...peopleCalendarManageGrants,
    ...peopleExpenseConfigGrants,
    ...financeP7FinanceGrants,
    ...financeP7OwnPayslipGrants,
    ...p7SupplyFinanceGrants,
    ...p7CommercialFinanceGrants,
  },
  accountant: {
    ...ownProfileGrants,
    ...approverGrants,
    ...crmReadAllGrants,
    ...salesRecordsReadAllGrants,
    ...salesCreatorGrants,
    ...salesCostReadGrants,
    ...billingReadAllGrants,
    ...billingPreparerGrants,
    ...accountantRecordAcceptanceGrants,
    ...p4AccountantGrants,
    ...salesVatRegisterGrants,
    ...leadReopenGrants,
    ...settingsFinanceGrants,
    ...projectMemberGrants,
    ...projectReadAllGrants,
    ...changeRequestApplyGrants,
    ...peopleSelfServiceGrants,
    ...financeP7AccountantGrants,
    ...financeP7OwnPayslipGrants,
    ...p7SupplyAccountantGrants,
    ...p7CommercialAccountantGrants,
  },
  sales: {
    ...staffBaseGrants,
    'crm.lead.read': 'own',
    'crm.lead.write': 'own',
    'crm.opportunity.read': 'own',
    'crm.opportunity.write': 'own',
    ...leadReopenGrants,
    ...opportunityReopenGrants,
    // Customers are shared master data, so a salesperson must see all of them to avoid creating a duplicate.
    'customer.read': 'all',
    'customer.write': 'all',
    'partners.read': 'all',
    'partners.write': 'all',
    'quotation.read': 'own',
    'quotation.draft': 'own',
    'quotation.submit': 'own',
    'quotation.send': 'own',
    'quotation.record_acceptance': 'own',
    'quotation.revise': 'own',
    ...salesCostReadGrants,
    'sales_order.read': 'own',
    'verification.read': 'own',
    ...projectMemberGrants,
    ...handoverPreparerGrants,
    ...peopleSelfServiceGrants,
    ...financeP7OwnPayslipGrants,
    ...p7SupplySalesGrants,
    ...p7CommercialSalesGrants,
  },
  // Marketing starts and works its own leads (create, read, qualify, hand off) and nothing else in sales: no
  // opportunity or quotation grant. Its customer read reaches only customers it owns (D55-6). Migration 0083
  // inserted the base rows; 0088 adds the profile picture and customer read rows 0083 missed.
  marketing: {
    ...staffBaseGrants,
    'crm.lead.read': 'own',
    'crm.lead.write': 'own',
    ...leadReopenGrants,
    'customer.read': 'own',
    ...projectMemberGrants,
    ...peopleSelfServiceGrants,
    ...financeP7OwnPayslipGrants,
    ...p7SupplyMarketingGrants,
    ...p7CommercialMarketingGrants,
  },
  // Portal users see and answer only quotations naming their own party (`customer_org`). Staff roles
  // get no portal grant; founder holds every permission at `all` by construction.
  customer_user: {
    ...customerPortalBaseGrants,
    ...portalProjectUserGrants,
    ...ownProfileGrants,
    ...p7CommercialCustomerUserGrants,
  },
  // D-P5-13: everything a customer user holds, plus approving change requests, signing off UAT and managing users.
  customer_admin: {
    ...customerPortalBaseGrants,
    ...portalProjectUserGrants,
    ...portalProjectAdminGrants,
    ...ownProfileGrants,
    ...p7CommercialCustomerAdminGrants,
  },
  vendor_user: { ...p4VendorUserGrants, ...ownProfileGrants },
  pmo: {
    ...staffBaseGrants,
    ...crmCreatedReadGrants,
    ...salesRecordsReadAllGrants,
    ...salesCreatorGrants,
    ...salesCostReadGrants,
    ...leadReopenGrants,
    'verification.review': 'all',
    ...projectMemberGrants,
    ...projectManagerGrants,
    // US-204: PMO prepares handovers too, for every deal.
    'project.handover.write': 'all',
    'project.handover.submit': 'all',
    ...projectAdminGrants,
    'project.cost.read': 'all',
    // Stage 2 of a timesheet is the Project Manager (D-P5-11), so PMO reads every timesheet.
    'timesheet.read': 'all',
    ...peopleSelfServiceGrants,
    ...financeP7OwnPayslipGrants,
    ...p7SupplyPmoGrants,
    ...p7CommercialPmoGrants,
  },
  // D50: Operations does not work leads, so no lead or opportunity read.
  // D-P5-11: the Operations Head takes a timesheet step when the line manager and the Project Manager collide.
  operations_head: {
    ...staffBaseGrants,
    ...salesRecordsReadAllGrants,
    ...projectMemberGrants,
    ...projectManagerGrants,
    'timesheet.read': 'all',
    ...peopleSelfServiceGrants,
    ...peopleCalendarManageGrants,
    ...financeP7OperationsHeadGrants,
    ...financeP7OwnPayslipGrants,
    ...p7SupplyOperationsHeadGrants,
    ...p7CommercialOperationsHeadGrants,
  },
  procurement: {
    ...staffBaseGrants,
    ...p4ProcurementGrants,
    ...projectMemberGrants,
    ...peopleSelfServiceGrants,
    ...financeP7OwnPayslipGrants,
    ...p7SupplyProcurementGrants,
  },
  warehouse: {
    ...staffBaseGrants,
    ...p4WarehouseGrants,
    ...projectMemberGrants,
    ...peopleSelfServiceGrants,
    ...financeP7OwnPayslipGrants,
    ...p7SupplyWarehouseGrants,
  },
  operations_officer: {
    ...staffBaseGrants,
    ...prRequesterGrants,
    ...projectMemberGrants,
    ...peopleSelfServiceGrants,
    ...financeP7OwnPayslipGrants,
    ...p7SupplyOperationsOfficerGrants,
  },
  // P7 (H01): HR. Sensitive People grants at `all` are not defaults: Kuu names their holders (PEOPLE_PROPOSED_GRANTS).
  hr: {
    ...staffBaseGrants,
    ...peopleSelfServiceGrants,
    ...peopleHrConfigGrants,
    ...financeP7OwnPayslipGrants,
    ...p7SupplyHrGrants,
  },
};

/** Permissions where the actor must not be someone who prepared the document (separation of duties). */
export const SOD_PERMISSIONS: readonly Permission[] = ['approvals.requests.act'];
