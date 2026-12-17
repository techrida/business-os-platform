// Drizzle tables for migration 0224_p5_projects_core: projects and delivery (P5, US-204 to US-219), with the project
// columns and checks 0226_p5_project_lifecycle adds or widens (eight statuses, plan_version, cancellation). Money is
// numeric(18,2), FX and cost rates numeric(18,6), hours numeric(5,2), all read as strings; wrap them in decimal.js,
// never Number(). The SQL in migrations/0224_p5_projects_core.sql is the source of truth (it also holds the lifecycle,
// immutability and budget-sum triggers, and the P5 grants and workflow seeds); this file only types the queries, so
// keep the two in step. projects.test.ts compares them. Every table is entity-owned (ADR 0027).
// Not modelled here, to keep the types free of cycles: projects_handover_fk (projects -> project_handovers; the other
// half of the cycle, project_handovers_project_fk, is; both are DEFERRABLE INITIALLY DEFERRED in SQL, which Drizzle
// does not express) and timesheet_entries_work_item_fk, which 0225 adds in SQL
// with the work items (src/schema/pm.ts imports this file). The sales_orders key the two customer-bound foreign keys
// point at (sales_orders_tenant_org_id_customer_unique) is added by 0224 in SQL only, like 0021's FK onto 0020.
// projects_contract_fk (projects -> contracts, 0970) is not modelled either: src/schema/contracts.ts imports this file.
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { approvalRequests } from './approvals.js';
import { customerContacts, customers } from './crm.js';
import { documents } from './documents.js';
import { departments, users } from './identity.js';
import { appSchema, organizations, parties, tenants } from './platform.js';
import { quotations } from './quotations.js';
import { billingScheduleLines, salesOrders } from './sales.js';

export const P5_CURRENCIES = ['NPR', 'INR', 'USD'] as const;
/** D-P5-02 (0226): Completed is reached only from UAT; Completed and Cancelled are terminal. */
export const PROJECT_STATUSES = [
  'draft',
  'planned',
  'active',
  'on_hold',
  'awaiting_customer',
  'uat',
  'completed',
  'cancelled',
] as const;
export const PROJECT_ORIGINS = ['handover', 'manual'] as const;
export const PROJECT_TYPES = ['service', 'hardware', 'software', 'mixed'] as const;
export const PROJECT_BUSINESS_CATEGORIES = [
  'custom_software',
  'website',
  'mobile_app',
  'erp',
  'ai_automation',
  'consulting',
  'support_amc',
  'hardware_supply',
] as const;
export const PROJECT_HANDOVER_STATUSES = ['draft', 'submitted', 'returned', 'accepted'] as const;
/** D-P5-02: the five closure checklist items; Completed needs every one done or waived. */
export const PROJECT_CLOSURE_ITEMS = [
  'deliverables_accepted',
  'uat_signed_off',
  'billing_complete',
  'support_handover',
  'profitability_reviewed',
] as const;
export const PROJECT_CLOSURE_ITEM_STATES = ['open', 'done', 'waived'] as const;
export const PROJECT_BUDGET_KINDS = ['baseline', 'revision'] as const;
export const PROJECT_BUDGET_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
  'superseded',
] as const;
export const PROJECT_BUDGET_LINE_CATEGORIES = [
  'labour',
  'materials',
  'subcontract',
  'travel',
  'contingency',
  'other',
] as const;
export const PROJECT_MILESTONE_STATUSES = [
  'planned',
  'in_progress',
  'delivered',
  'accepted',
  'cancelled',
] as const;
/** not_billing: no schedule line; pending: linked, not yet billable; billable: marked from delivery (D-P5-06). */
export const PROJECT_MILESTONE_BILLING_STATUSES = ['not_billing', 'pending', 'billable'] as const;
export const PROJECT_DELIVERABLE_STATUSES = [
  'pending',
  'delivered',
  'accepted',
  'rejected',
] as const;
export const TIMESHEET_UNITS = ['hours', 'half_day', 'full_day'] as const;
export const TIMESHEET_ENTRY_STATUSES = [
  'draft',
  'submitted',
  'line_manager_approved',
  'approved',
  'returned',
  'rejected',
] as const;
export const CHANGE_REQUEST_STATUSES = [
  'submitted',
  'assessing',
  'pending_internal_approval',
  'pending_customer_approval',
  'approved',
  'applied',
  'rejected',
  'withdrawn',
] as const;
export const CHANGE_REQUEST_ORIGINS = ['portal', 'staff'] as const;
export const CHANGE_REQUEST_PRICING = ['priced', 'non_priced'] as const;
export const CHANGE_REQUEST_CUSTOMER_DECISIONS = ['pending', 'approved', 'rejected'] as const;
export const CHANGE_REQUEST_DESCOPE_MODES = ['reduce_planned_lines', 'credit_note'] as const;
/** D-P5-08, carry-forward 2: a change whose NPR equivalent, added or removed, is above this needs a signed addendum. */
export const CHANGE_REQUEST_ADDENDUM_THRESHOLD_NPR = '100000.00';
export const UAT_SESSION_STATUSES = [
  'draft',
  'sent_to_customer',
  'accepted',
  'accepted_with_observations',
  'rejected',
] as const;
export const UAT_TEST_CASE_RESULTS = ['not_run', 'passed', 'failed'] as const;
export const UAT_WAIVER_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export const UAT_SEVERITIES = ['critical', 'major', 'minor', 'cosmetic'] as const;
export const UAT_OBSERVATION_STATUSES = ['open', 'fixed', 'waived', 'closed'] as const;
export const PORTAL_AUTHOR_KINDS = ['customer', 'staff'] as const;
export const PROJECT_SHARED_DOCUMENT_KINDS = [
  'purchase_order',
  'acceptance_evidence',
  'change_request_file',
  'uat_feedback',
  'deliverable',
  'other',
] as const;

export const projectSettings = appSchema.table(
  'project_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    workdayHours: numeric('workday_hours', { precision: 4, scale: 2 }).notNull().default('8.00'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_settings_tenant_id_unique').on(t.tenantId, t.id),
    unique('project_settings_tenant_org_unique').on(t.tenantId, t.organizationId),
    foreignKey({
      name: 'project_settings_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    check(
      'project_settings_workday_hours_check',
      sql`${t.workdayHours} > 0 AND ${t.workdayHours} <= 24`,
    ),
    check('project_settings_version_check', sql`${t.version} >= 1`),
  ],
);

export const projects = appSchema.table(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    status: text('status', { enum: PROJECT_STATUSES }).notNull().default('draft'),
    origin: text('origin', { enum: PROJECT_ORIGINS }).notNull(),
    type: text('type', { enum: PROJECT_TYPES }).notNull(),
    // 0895 (C29): optional business category (US-207).
    businessCategory: text('business_category', { enum: PROJECT_BUSINESS_CATEGORIES }),
    customerPartyId: uuid('customer_party_id'),
    customerPartyKind: text('customer_party_kind').generatedAlwaysAs(sql`'customer'`),
    customerContactId: uuid('customer_contact_id'),
    salesOrderId: uuid('sales_order_id'),
    quotationId: uuid('quotation_id'),
    handoverId: uuid('handover_id'),
    /** The signed contract of the sales order (C17, 0970). Its foreign key projects_contract_fk is SQL only. */
    contractId: uuid('contract_id'),
    projectManagerUserId: uuid('project_manager_user_id').notNull(),
    departmentId: uuid('department_id'),
    scope: text('scope').notNull().default(''),
    plannedStart: date('planned_start', { mode: 'string' }),
    plannedEnd: date('planned_end', { mode: 'string' }),
    currency: char('currency', { length: 3, enum: P5_CURRENCIES }).notNull().default('NPR'),
    fxRate: numeric('fx_rate', { precision: 18, scale: 6 }).notNull().default('1'),
    contractValue: numeric('contract_value', { precision: 18, scale: 2 }).notNull().default('0'),
    contractValueNpr: numeric('contract_value_npr', { precision: 18, scale: 2 })
      .notNull()
      .default('0'),
    manualReason: text('manual_reason'),
    baselineBudgetApprovedAt: timestamp('baseline_budget_approved_at', { withTimezone: true }),
    holdReason: text('hold_reason'),
    heldAt: timestamp('held_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    // 0226: bumped by the API when an approved change request changes the plan.
    planVersion: integer('plan_version').notNull().default(1),
    // 0226: set together when an approved project_cancellation request cancels the project.
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    cancelApprovalRequestId: uuid('cancel_approval_request_id'),
  },
  (t) => [
    unique('projects_tenant_id_unique').on(t.tenantId, t.id),
    unique('projects_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('projects_tenant_org_id_sales_order_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
      t.salesOrderId,
    ),
    unique('projects_tenant_org_id_sales_order_handover_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
      t.salesOrderId,
      t.handoverId,
    ),
    unique('projects_tenant_org_code_unique').on(t.tenantId, t.organizationId, t.code),
    unique('projects_tenant_org_handover_unique').on(t.tenantId, t.organizationId, t.handoverId),
    foreignKey({
      name: 'projects_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'projects_customer_party_fk',
      columns: [t.tenantId, t.customerPartyId, t.customerPartyKind],
      foreignColumns: [parties.tenantId, parties.id, parties.kind],
    }),
    foreignKey({
      name: 'projects_customer_fk',
      columns: [t.tenantId, t.customerPartyId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'projects_customer_contact_fk',
      columns: [t.tenantId, t.customerPartyId, t.customerContactId],
      foreignColumns: [customerContacts.tenantId, customerContacts.customerId, customerContacts.id],
    }),
    foreignKey({
      name: 'projects_sales_order_customer_fk',
      columns: [t.tenantId, t.organizationId, t.salesOrderId, t.customerPartyId],
      foreignColumns: [
        salesOrders.tenantId,
        salesOrders.organizationId,
        salesOrders.id,
        salesOrders.customerPartyId,
      ],
    }),
    foreignKey({
      name: 'projects_quotation_fk',
      columns: [t.tenantId, t.organizationId, t.quotationId],
      foreignColumns: [quotations.tenantId, quotations.organizationId, quotations.id],
    }),
    foreignKey({
      name: 'projects_project_manager_user_fk',
      columns: [t.tenantId, t.projectManagerUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'projects_department_fk',
      columns: [t.tenantId, t.organizationId, t.departmentId],
      foreignColumns: [departments.tenantId, departments.organizationId, departments.id],
    }),
    foreignKey({
      name: 'projects_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'projects_cancel_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.cancelApprovalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    check(
      'projects_status_check',
      sql`${t.status} in ('draft', 'planned', 'active', 'on_hold', 'awaiting_customer', 'uat', 'completed', 'cancelled')`,
    ),
    check('projects_origin_check', sql`${t.origin} in ('handover', 'manual')`),
    check('projects_type_check', sql`${t.type} in ('service', 'hardware', 'software', 'mixed')`),
    check(
      'projects_business_category_check',
      sql`${t.businessCategory} in ('custom_software', 'website', 'mobile_app', 'erp', 'ai_automation', 'consulting', 'support_amc', 'hardware_supply')`,
    ),
    check(
      'projects_customer_check',
      sql`${t.customerPartyId} IS NOT NULL OR (${t.origin} = 'manual' AND ${t.salesOrderId} IS NULL AND ${t.customerContactId} IS NULL AND ${t.quotationId} IS NULL)`,
    ),
    check('projects_code_check', sql`length(btrim(${t.code})) > 0`),
    check('projects_name_check', sql`length(btrim(${t.name})) > 0`),
    check(
      'projects_origin_handover_check',
      sql`(${t.origin} = 'handover') = (${t.handoverId} IS NOT NULL) AND (${t.handoverId} IS NULL OR ${t.salesOrderId} IS NOT NULL)`,
    ),
    check(
      'projects_manual_reason_check',
      sql`(${t.origin} = 'manual') = (COALESCE(length(btrim(${t.manualReason})), 0) > 0)`,
    ),
    check('projects_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check(
      'projects_amounts_check',
      sql`${t.fxRate} > 0 AND ${t.contractValue} >= 0 AND ${t.contractValueNpr} >= 0`,
    ),
    check(
      'projects_npr_check',
      sql`CASE WHEN ${t.currency} = 'NPR' THEN ${t.fxRate} = 1 AND ${t.contractValueNpr} = ${t.contractValue} ELSE ${t.contractValueNpr} = round(${t.contractValue} * ${t.fxRate}, 2) END`,
    ),
    check(
      'projects_planned_dates_check',
      sql`${t.plannedStart} IS NULL OR ${t.plannedEnd} IS NULL OR ${t.plannedStart} <= ${t.plannedEnd}`,
    ),
    check(
      'projects_active_budget_check',
      sql`${t.status} NOT IN ('active', 'awaiting_customer', 'uat', 'completed') OR ${t.baselineBudgetApprovedAt} IS NOT NULL`,
    ),
    check(
      'projects_hold_check',
      sql`(${t.status} = 'on_hold') = (${t.heldAt} IS NOT NULL) AND (${t.status} <> 'on_hold' OR COALESCE(length(btrim(${t.holdReason})), 0) > 0)`,
    ),
    check(
      'projects_completed_check',
      sql`(${t.status} = 'completed') = (${t.completedAt} IS NOT NULL)`,
    ),
    check('projects_version_check', sql`${t.version} >= 1`),
    check('projects_plan_version_check', sql`${t.planVersion} >= 1`),
    check(
      'projects_cancelled_check',
      sql`(${t.status} = 'cancelled') = (${t.cancelledAt} IS NOT NULL) AND (${t.status} <> 'cancelled' OR (COALESCE(length(btrim(${t.cancelReason})), 0) > 0 AND ${t.cancelApprovalRequestId} IS NOT NULL))`,
    ),
    index('projects_tenant_customer_party_idx').on(t.tenantId, t.customerPartyId),
    index('projects_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
    index('projects_tenant_org_pm_idx').on(t.tenantId, t.organizationId, t.projectManagerUserId),
    index('projects_tenant_org_sales_order_idx').on(t.tenantId, t.organizationId, t.salesOrderId),
  ],
);

export const projectHandovers = appSchema.table(
  'project_handovers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    salesOrderId: uuid('sales_order_id').notNull(),
    customerPartyId: uuid('customer_party_id'),
    customerPartyKind: text('customer_party_kind').generatedAlwaysAs(sql`'customer'`),
    quotationId: uuid('quotation_id'),
    status: text('status', { enum: PROJECT_HANDOVER_STATUSES }).notNull().default('draft'),
    checklist: jsonb('checklist')
      .notNull()
      .default(sql`'[]'::jsonb`),
    proposedProjectManagerUserId: uuid('proposed_project_manager_user_id'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: uuid('submitted_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedBy: uuid('decided_by'),
    returnReason: text('return_reason'),
    returnCount: integer('return_count').notNull().default(0),
    escalationRequired: boolean('escalation_required').generatedAlwaysAs(sql`"return_count" >= 2`),
    escalatedAt: timestamp('escalated_at', { withTimezone: true }),
    projectId: uuid('project_id'),
    createdBy: uuid('created_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_handovers_tenant_id_unique').on(t.tenantId, t.id),
    unique('project_handovers_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('project_handovers_tenant_org_id_sales_order_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
      t.salesOrderId,
    ),
    unique('project_handovers_tenant_org_id_sales_order_project_unique').on(
      t.tenantId,
      t.organizationId,
      t.id,
      t.salesOrderId,
      t.projectId,
    ),
    unique('project_handovers_tenant_org_sales_order_unique').on(
      t.tenantId,
      t.organizationId,
      t.salesOrderId,
    ),
    foreignKey({
      name: 'project_handovers_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'project_handovers_customer_party_fk',
      columns: [t.tenantId, t.customerPartyId, t.customerPartyKind],
      foreignColumns: [parties.tenantId, parties.id, parties.kind],
    }),
    foreignKey({
      name: 'project_handovers_customer_fk',
      columns: [t.tenantId, t.customerPartyId],
      foreignColumns: [customers.tenantId, customers.id],
    }),
    foreignKey({
      name: 'project_handovers_sales_order_customer_fk',
      columns: [t.tenantId, t.organizationId, t.salesOrderId, t.customerPartyId],
      foreignColumns: [
        salesOrders.tenantId,
        salesOrders.organizationId,
        salesOrders.id,
        salesOrders.customerPartyId,
      ],
    }),
    foreignKey({
      name: 'project_handovers_quotation_fk',
      columns: [t.tenantId, t.organizationId, t.quotationId],
      foreignColumns: [quotations.tenantId, quotations.organizationId, quotations.id],
    }),
    foreignKey({
      name: 'project_handovers_proposed_pm_user_fk',
      columns: [t.tenantId, t.proposedProjectManagerUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'project_handovers_submitted_by_user_fk',
      columns: [t.tenantId, t.submittedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'project_handovers_decided_by_user_fk',
      columns: [t.tenantId, t.decidedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'project_handovers_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'project_handovers_status_check',
      sql`${t.status} in ('draft', 'submitted', 'returned', 'accepted')`,
    ),
    check('project_handovers_customer_check', sql`${t.customerPartyId} IS NOT NULL`),
    check('project_handovers_checklist_check', sql`jsonb_typeof(${t.checklist}) = 'array'`),
    check(
      'project_handovers_submitted_check',
      sql`${t.status} = 'draft' OR (${t.submittedAt} IS NOT NULL AND ${t.submittedBy} IS NOT NULL)`,
    ),
    check(
      'project_handovers_decided_check',
      sql`${t.status} NOT IN ('returned', 'accepted') OR (${t.decidedAt} IS NOT NULL AND ${t.decidedBy} IS NOT NULL)`,
    ),
    check(
      'project_handovers_return_check',
      sql`${t.status} <> 'returned' OR COALESCE(length(btrim(${t.returnReason})), 0) > 0`,
    ),
    check('project_handovers_return_count_check', sql`${t.returnCount} >= 0`),
    check(
      'project_handovers_escalated_check',
      sql`${t.escalatedAt} IS NULL OR ${t.returnCount} >= 2`,
    ),
    check(
      'project_handovers_project_check',
      sql`(${t.status} = 'accepted') = (${t.projectId} IS NOT NULL)`,
    ),
    check('project_handovers_version_check', sql`${t.version} >= 1`),
    // DEFERRABLE INITIALLY DEFERRED in SQL: the accepted handover names a project of its own order that names it back.
    foreignKey({
      name: 'project_handovers_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.salesOrderId, t.id],
      foreignColumns: [
        projects.tenantId,
        projects.organizationId,
        projects.id,
        projects.salesOrderId,
        projects.handoverId,
      ],
    }),
    index('project_handovers_tenant_customer_party_idx').on(t.tenantId, t.customerPartyId),
    index('project_handovers_tenant_org_status_idx').on(t.tenantId, t.organizationId, t.status),
  ],
);

export const projectTeamMembers = appSchema.table(
  'project_team_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    userId: uuid('user_id').notNull(),
    projectRole: text('project_role').notNull(),
    joinedOn: date('joined_on', { mode: 'string' })
      .notNull()
      .default(sql`CURRENT_DATE`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_team_members_tenant_id_unique').on(t.tenantId, t.id),
    unique('project_team_members_tenant_org_project_user_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.userId,
    ),
    foreignKey({
      name: 'project_team_members_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'project_team_members_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'project_team_members_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('project_team_members_role_check', sql`length(btrim(${t.projectRole})) BETWEEN 1 AND 80`),
    index('project_team_members_tenant_user_idx').on(t.tenantId, t.userId),
  ],
);

export const projectClosureChecklists = appSchema.table(
  'project_closure_checklists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    item: text('item', { enum: PROJECT_CLOSURE_ITEMS }).notNull(),
    state: text('state', { enum: PROJECT_CLOSURE_ITEM_STATES }).notNull().default('open'),
    waiverApprovalRequestId: uuid('waiver_approval_request_id'),
    note: text('note'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedBy: uuid('completed_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_closure_checklists_tenant_id_unique').on(t.tenantId, t.id),
    unique('project_closure_checklists_tenant_org_project_item_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.item,
    ),
    foreignKey({
      name: 'project_closure_checklists_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'project_closure_checklists_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'project_closure_checklists_waiver_request_fk',
      columns: [t.tenantId, t.organizationId, t.waiverApprovalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'project_closure_checklists_completed_by_user_fk',
      columns: [t.tenantId, t.completedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'project_closure_checklists_item_check',
      sql`${t.item} in ('deliverables_accepted', 'uat_signed_off', 'billing_complete', 'support_handover', 'profitability_reviewed')`,
    ),
    check('project_closure_checklists_state_check', sql`${t.state} in ('open', 'done', 'waived')`),
    check(
      'project_closure_checklists_waiver_check',
      sql`(${t.state} = 'waived') = (${t.waiverApprovalRequestId} IS NOT NULL)`,
    ),
    check(
      'project_closure_checklists_waivable_check',
      sql`${t.state} <> 'waived' OR ${t.item} = 'uat_signed_off'`,
    ),
    check(
      'project_closure_checklists_completed_check',
      sql`(${t.state} = 'open') = (${t.completedAt} IS NULL)`,
    ),
    check('project_closure_checklists_version_check', sql`${t.version} >= 1`),
  ],
);

export const projectBudgets = appSchema.table(
  'project_budgets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    kind: text('kind', { enum: PROJECT_BUDGET_KINDS }).notNull(),
    revisionNo: integer('revision_no').notNull(),
    status: text('status', { enum: PROJECT_BUDGET_STATUSES }).notNull().default('draft'),
    currency: char('currency', { length: 3, enum: P5_CURRENCIES }).notNull(),
    fxRate: numeric('fx_rate', { precision: 18, scale: 6 }).notNull(),
    totalAmount: numeric('total_amount', { precision: 18, scale: 2 }).notNull().default('0'),
    totalNprEquiv: numeric('total_npr_equiv', { precision: 18, scale: 2 }).notNull().default('0'),
    reason: text('reason'),
    approvalRequestId: uuid('approval_request_id'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: uuid('submitted_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    supersededByBudgetId: uuid('superseded_by_budget_id'),
    createdBy: uuid('created_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_budgets_tenant_id_unique').on(t.tenantId, t.id),
    unique('project_budgets_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('project_budgets_tenant_org_project_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.id,
    ),
    unique('project_budgets_tenant_org_project_revision_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.revisionNo,
    ),
    foreignKey({
      name: 'project_budgets_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'project_budgets_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'project_budgets_superseded_by_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.supersededByBudgetId],
      foreignColumns: [t.tenantId, t.organizationId, t.projectId, t.id],
    }),
    foreignKey({
      name: 'project_budgets_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'project_budgets_submitted_by_user_fk',
      columns: [t.tenantId, t.submittedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'project_budgets_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('project_budgets_kind_check', sql`${t.kind} in ('baseline', 'revision')`),
    check(
      'project_budgets_status_check',
      sql`${t.status} in ('draft', 'pending_approval', 'approved', 'rejected', 'superseded')`,
    ),
    check(
      'project_budgets_revision_check',
      sql`(${t.kind} = 'baseline') = (${t.revisionNo} = 0) AND ${t.revisionNo} >= 0`,
    ),
    check(
      'project_budgets_reason_check',
      sql`${t.kind} = 'baseline' OR COALESCE(length(btrim(${t.reason})), 0) > 0`,
    ),
    check('project_budgets_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check('project_budgets_fx_rate_check', sql`${t.fxRate} > 0`),
    check('project_budgets_amounts_check', sql`${t.totalAmount} >= 0 AND ${t.totalNprEquiv} >= 0`),
    check(
      'project_budgets_npr_check',
      sql`CASE WHEN ${t.currency} = 'NPR' THEN ${t.fxRate} = 1 AND ${t.totalNprEquiv} = ${t.totalAmount} ELSE ${t.totalNprEquiv} = round(${t.totalAmount} * ${t.fxRate}, 2) END`,
    ),
    check(
      'project_budgets_submitted_check',
      sql`${t.status} = 'draft' OR ${t.submittedAt} IS NOT NULL`,
    ),
    check(
      'project_budgets_approved_check',
      sql`(${t.status} IN ('approved', 'superseded')) = (${t.approvedAt} IS NOT NULL)`,
    ),
    check(
      'project_budgets_approval_request_check',
      sql`${t.status} NOT IN ('approved', 'superseded') OR ${t.approvalRequestId} IS NOT NULL`,
    ),
    check(
      'project_budgets_rejected_check',
      sql`(${t.status} = 'rejected') = (${t.rejectedAt} IS NOT NULL)`,
    ),
    check(
      'project_budgets_superseded_check',
      sql`(${t.status} = 'superseded') = (${t.supersededAt} IS NOT NULL) AND (${t.status} = 'superseded') = (${t.supersededByBudgetId} IS NOT NULL) AND ${t.supersededByBudgetId} IS DISTINCT FROM ${t.id}`,
    ),
    check('project_budgets_version_check', sql`${t.version} >= 1`),
    uniqueIndex('project_budgets_one_approved_per_project')
      .on(t.tenantId, t.organizationId, t.projectId)
      .where(sql`${t.status} = 'approved'`),
  ],
);

export const projectBudgetLines = appSchema.table(
  'project_budget_lines',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    budgetId: uuid('budget_id').notNull(),
    lineNo: integer('line_no').notNull(),
    category: text('category', { enum: PROJECT_BUDGET_LINE_CATEGORIES }).notNull(),
    description: text('description').notNull(),
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    nprEquiv: numeric('npr_equiv', { precision: 18, scale: 2 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_budget_lines_tenant_id_unique').on(t.tenantId, t.id),
    unique('project_budget_lines_tenant_org_budget_line_no_unique').on(
      t.tenantId,
      t.organizationId,
      t.budgetId,
      t.lineNo,
    ),
    foreignKey({
      name: 'project_budget_lines_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'project_budget_lines_budget_fk',
      columns: [t.tenantId, t.organizationId, t.budgetId],
      foreignColumns: [projectBudgets.tenantId, projectBudgets.organizationId, projectBudgets.id],
    }),
    check('project_budget_lines_line_no_check', sql`${t.lineNo} >= 1`),
    check(
      'project_budget_lines_category_check',
      sql`${t.category} in ('labour', 'materials', 'subcontract', 'travel', 'contingency', 'other')`,
    ),
    check(
      'project_budget_lines_description_check',
      sql`length(btrim(${t.description})) BETWEEN 1 AND 500`,
    ),
    check('project_budget_lines_amounts_check', sql`${t.amount} >= 0 AND ${t.nprEquiv} >= 0`),
  ],
);

export const projectMilestones = appSchema.table(
  'project_milestones',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    seq: integer('seq').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    dueDate: date('due_date', { mode: 'string' }),
    status: text('status', { enum: PROJECT_MILESTONE_STATUSES }).notNull().default('planned'),
    customerVisible: boolean('customer_visible').notNull().default(false),
    requiresCustomerSignOff: boolean('requires_customer_sign_off').notNull().default(true),
    salesOrderId: uuid('sales_order_id'),
    salesOrderScheduleLineSeq: integer('sales_order_schedule_line_seq'),
    billingStatus: text('billing_status', { enum: PROJECT_MILESTONE_BILLING_STATUSES })
      .notNull()
      .default('not_billing'),
    signedOffAt: timestamp('signed_off_at', { withTimezone: true }),
    signedOffBy: uuid('signed_off_by'),
    signOffDocumentId: uuid('sign_off_document_id'),
    billableMarkedAt: timestamp('billable_marked_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_milestones_tenant_id_unique').on(t.tenantId, t.id),
    unique('project_milestones_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('project_milestones_tenant_org_project_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.id,
    ),
    unique('project_milestones_tenant_org_project_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.seq,
    ),
    unique('project_milestones_tenant_org_schedule_line_unique').on(
      t.tenantId,
      t.organizationId,
      t.salesOrderId,
      t.salesOrderScheduleLineSeq,
    ),
    foreignKey({
      name: 'project_milestones_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'project_milestones_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'project_milestones_project_sales_order_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.salesOrderId],
      foreignColumns: [
        projects.tenantId,
        projects.organizationId,
        projects.id,
        projects.salesOrderId,
      ],
    }),
    foreignKey({
      name: 'project_milestones_schedule_line_fk',
      columns: [t.tenantId, t.organizationId, t.salesOrderId, t.salesOrderScheduleLineSeq],
      foreignColumns: [
        billingScheduleLines.tenantId,
        billingScheduleLines.organizationId,
        billingScheduleLines.salesOrderId,
        billingScheduleLines.seq,
      ],
    }),
    foreignKey({
      name: 'project_milestones_sign_off_document_fk',
      columns: [t.tenantId, t.organizationId, t.signOffDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'project_milestones_signed_off_by_user_fk',
      columns: [t.tenantId, t.signedOffBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('project_milestones_seq_check', sql`${t.seq} >= 1`),
    check('project_milestones_title_check', sql`length(btrim(${t.title})) BETWEEN 1 AND 200`),
    check(
      'project_milestones_status_check',
      sql`${t.status} in ('planned', 'in_progress', 'delivered', 'accepted', 'cancelled')`,
    ),
    check(
      'project_milestones_billing_status_check',
      sql`${t.billingStatus} in ('not_billing', 'pending', 'billable')`,
    ),
    check(
      'project_milestones_schedule_line_check',
      sql`(${t.salesOrderId} IS NULL) = (${t.salesOrderScheduleLineSeq} IS NULL) AND (${t.salesOrderScheduleLineSeq} IS NULL) = (${t.billingStatus} = 'not_billing')`,
    ),
    check(
      'project_milestones_billable_check',
      sql`(${t.billingStatus} = 'billable') = (${t.billableMarkedAt} IS NOT NULL)`,
    ),
    check(
      'project_milestones_signed_off_check',
      sql`(${t.signedOffAt} IS NULL) = (${t.signedOffBy} IS NULL)`,
    ),
    check('project_milestones_version_check', sql`${t.version} >= 1`),
  ],
);

export const projectDeliverables = appSchema.table(
  'project_deliverables',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    milestoneId: uuid('milestone_id').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    dueDate: date('due_date', { mode: 'string' }),
    status: text('status', { enum: PROJECT_DELIVERABLE_STATUSES }).notNull().default('pending'),
    documentIds: uuid('document_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_deliverables_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'project_deliverables_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'project_deliverables_milestone_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.milestoneId],
      foreignColumns: [
        projectMilestones.tenantId,
        projectMilestones.organizationId,
        projectMilestones.projectId,
        projectMilestones.id,
      ],
    }),
    check('project_deliverables_title_check', sql`length(btrim(${t.title})) BETWEEN 1 AND 200`),
    check(
      'project_deliverables_status_check',
      sql`${t.status} in ('pending', 'delivered', 'accepted', 'rejected')`,
    ),
    check('project_deliverables_version_check', sql`${t.version} >= 1`),
    index('project_deliverables_tenant_org_milestone_idx').on(
      t.tenantId,
      t.organizationId,
      t.milestoneId,
    ),
  ],
);

export const employeeCostRates = appSchema.table(
  'employee_cost_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    userId: uuid('user_id').notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    effectiveTo: date('effective_to', { mode: 'string' }),
    currency: char('currency', { length: 3, enum: P5_CURRENCIES }).notNull().default('NPR'),
    hourlyRate: numeric('hourly_rate', { precision: 18, scale: 6 }).notNull(),
    dailyRate: numeric('daily_rate', { precision: 18, scale: 6 }),
    /** 0227: what an hour or a day of the person is billed at; NULL when no billable rate is set. */
    billableHourlyRate: numeric('billable_hourly_rate', { precision: 18, scale: 6 }),
    billableDailyRate: numeric('billable_daily_rate', { precision: 18, scale: 6 }),
    note: text('note'),
    endReason: text('end_reason'),
    createdBy: uuid('created_by'),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('employee_cost_rates_tenant_id_unique').on(t.tenantId, t.id),
    unique('employee_cost_rates_tenant_org_user_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.userId,
      t.id,
    ),
    unique('employee_cost_rates_tenant_org_user_from_unique').on(
      t.tenantId,
      t.organizationId,
      t.userId,
      t.effectiveFrom,
    ),
    foreignKey({
      name: 'employee_cost_rates_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'employee_cost_rates_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'employee_cost_rates_created_by_user_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('employee_cost_rates_currency_check', sql`${t.currency} in ('NPR', 'INR', 'USD')`),
    check(
      'employee_cost_rates_rates_check',
      sql`${t.hourlyRate} > 0 AND (${t.dailyRate} IS NULL OR ${t.dailyRate} > 0)`,
    ),
    check(
      'employee_cost_rates_billable_rates_check',
      sql`(${t.billableHourlyRate} IS NULL OR ${t.billableHourlyRate} >= 0) AND (${t.billableDailyRate} IS NULL OR ${t.billableDailyRate} >= 0)`,
    ),
    check(
      'employee_cost_rates_dates_check',
      sql`${t.effectiveTo} IS NULL OR ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    check('employee_cost_rates_version_check', sql`${t.version} >= 1`),
  ],
);

export const timesheetEntries = appSchema.table(
  'timesheet_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    userId: uuid('user_id').notNull(),
    projectId: uuid('project_id').notNull(),
    workItemId: uuid('work_item_id'),
    workDate: date('work_date', { mode: 'string' }).notNull(),
    unit: text('unit', { enum: TIMESHEET_UNITS }).notNull(),
    quantity: numeric('quantity', { precision: 5, scale: 2 }).notNull(),
    workdayHours: numeric('workday_hours', { precision: 4, scale: 2 }).notNull().default('8.00'),
    hours: numeric('hours', { precision: 5, scale: 2 }).notNull(),
    billable: boolean('billable').notNull(),
    description: text('description').notNull(),
    status: text('status', { enum: TIMESHEET_ENTRY_STATUSES }).notNull().default('draft'),
    approvalRequestId: uuid('approval_request_id'),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    lineManagerApprovedAt: timestamp('line_manager_approved_at', { withTimezone: true }),
    lineManagerApprovedBy: uuid('line_manager_approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    approvedBy: uuid('approved_by'),
    decisionReason: text('decision_reason'),
    costRateId: uuid('cost_rate_id'),
    costCurrency: char('cost_currency', { length: 3, enum: P5_CURRENCIES }),
    frozenCostRate: numeric('frozen_cost_rate', { precision: 18, scale: 6 }),
    computedCost: numeric('computed_cost', { precision: 18, scale: 2 }),
    /** 0227: the billable hourly rate of the frozen rate card row (NULL when it has none) and its amount. */
    frozenBillableRate: numeric('frozen_billable_rate', { precision: 18, scale: 6 }),
    computedBillableAmount: numeric('computed_billable_amount', { precision: 18, scale: 2 }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('timesheet_entries_tenant_id_unique').on(t.tenantId, t.id),
    unique('timesheet_entries_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    foreignKey({
      name: 'timesheet_entries_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'timesheet_entries_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'timesheet_entries_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'timesheet_entries_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'timesheet_entries_line_manager_user_fk',
      columns: [t.tenantId, t.lineManagerApprovedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'timesheet_entries_approved_by_user_fk',
      columns: [t.tenantId, t.approvedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'timesheet_entries_cost_rate_fk',
      columns: [t.tenantId, t.organizationId, t.userId, t.costRateId],
      foreignColumns: [
        employeeCostRates.tenantId,
        employeeCostRates.organizationId,
        employeeCostRates.userId,
        employeeCostRates.id,
      ],
    }),
    check('timesheet_entries_unit_check', sql`${t.unit} in ('hours', 'half_day', 'full_day')`),
    check(
      'timesheet_entries_status_check',
      sql`${t.status} in ('draft', 'submitted', 'line_manager_approved', 'approved', 'returned', 'rejected')`,
    ),
    check(
      'timesheet_entries_quantity_check',
      sql`${t.quantity} > 0 AND (${t.unit} = 'hours' OR ${t.quantity} = 1)`,
    ),
    check(
      'timesheet_entries_workday_hours_check',
      sql`${t.workdayHours} > 0 AND ${t.workdayHours} <= 24`,
    ),
    check(
      'timesheet_entries_hours_check',
      sql`${t.hours} > 0 AND ${t.hours} <= 24 AND ${t.hours} = CASE ${t.unit} WHEN 'hours' THEN ${t.quantity} WHEN 'half_day' THEN round(${t.workdayHours} / 2, 2) ELSE ${t.workdayHours} END`,
    ),
    check(
      'timesheet_entries_description_check',
      sql`length(btrim(${t.description})) BETWEEN 1 AND 2000`,
    ),
    check(
      'timesheet_entries_submitted_check',
      sql`${t.status} IN ('draft', 'returned') OR ${t.submittedAt} IS NOT NULL`,
    ),
    check(
      'timesheet_entries_line_manager_check',
      sql`(${t.lineManagerApprovedAt} IS NULL) = (${t.lineManagerApprovedBy} IS NULL) AND (${t.status} NOT IN ('line_manager_approved', 'approved') OR ${t.lineManagerApprovedAt} IS NOT NULL) AND (${t.status} NOT IN ('draft', 'submitted') OR ${t.lineManagerApprovedAt} IS NULL)`,
    ),
    check(
      'timesheet_entries_approved_check',
      sql`(${t.status} = 'approved') = (${t.approvedAt} IS NOT NULL) AND (${t.approvedAt} IS NULL) = (${t.approvedBy} IS NULL)`,
    ),
    check(
      'timesheet_entries_approvers_check',
      sql`(${t.lineManagerApprovedBy} IS NULL OR ${t.lineManagerApprovedBy} <> ${t.userId}) AND (${t.approvedBy} IS NULL OR (${t.approvedBy} <> ${t.userId} AND ${t.approvedBy} IS DISTINCT FROM ${t.lineManagerApprovedBy}))`,
    ),
    check(
      'timesheet_entries_reason_check',
      sql`${t.status} NOT IN ('returned', 'rejected') OR COALESCE(length(btrim(${t.decisionReason})), 0) > 0`,
    ),
    check(
      'timesheet_entries_cost_fields_check',
      sql`(${t.costRateId} IS NULL) = (${t.frozenCostRate} IS NULL) AND (${t.frozenCostRate} IS NULL) = (${t.computedCost} IS NULL) AND (${t.computedCost} IS NULL) = (${t.costCurrency} IS NULL)`,
    ),
    check(
      'timesheet_entries_cost_frozen_check',
      sql`(${t.status} = 'approved') = (${t.frozenCostRate} IS NOT NULL) AND (${t.frozenCostRate} IS NULL OR (${t.frozenCostRate} > 0 AND ${t.computedCost} = round(${t.hours} * ${t.frozenCostRate}, 2) AND ${t.costCurrency} in ('NPR', 'INR', 'USD')))`,
    ),
    check(
      'timesheet_entries_billable_fields_check',
      sql`(${t.frozenBillableRate} IS NULL) = (${t.computedBillableAmount} IS NULL)`,
    ),
    check(
      'timesheet_entries_billable_frozen_check',
      sql`${t.frozenBillableRate} IS NULL OR (${t.status} = 'approved' AND ${t.frozenBillableRate} >= 0 AND ${t.computedBillableAmount} = CASE WHEN ${t.billable} THEN round(${t.hours} * ${t.frozenBillableRate}, 2) ELSE 0 END)`,
    ),
    check('timesheet_entries_version_check', sql`${t.version} >= 1`),
    index('timesheet_entries_tenant_org_user_date_idx').on(
      t.tenantId,
      t.organizationId,
      t.userId,
      t.workDate,
    ),
    index('timesheet_entries_tenant_org_project_status_idx').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.status,
    ),
  ],
);

export const projectChangeRequests = appSchema.table(
  'project_change_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    number: text('number').notNull(),
    origin: text('origin', { enum: CHANGE_REQUEST_ORIGINS }).notNull(),
    title: text('title').notNull(),
    description: text('description').notNull(),
    reason: text('reason').notNull(),
    status: text('status', { enum: CHANGE_REQUEST_STATUSES }).notNull().default('submitted'),
    requestedBy: uuid('requested_by').notNull(),
    pricing: text('pricing', { enum: CHANGE_REQUEST_PRICING }),
    currency: char('currency', { length: 3, enum: P5_CURRENCIES }),
    amount: numeric('amount', { precision: 18, scale: 2 }),
    fxRate: numeric('fx_rate', { precision: 18, scale: 6 }),
    nprEquivalent: numeric('npr_equivalent', { precision: 18, scale: 2 }),
    requiresSignedAddendum: boolean('requires_signed_addendum').notNull().default(false),
    signedAddendumDocumentId: uuid('signed_addendum_document_id'),
    scopeImpact: text('scope_impact'),
    effortHours: numeric('effort_hours', { precision: 8, scale: 2 }),
    timelineImpactDays: integer('timeline_impact_days'),
    budgetImpact: text('budget_impact'),
    internalCostImpactNpr: numeric('internal_cost_impact_npr', { precision: 18, scale: 2 }),
    marginImpactPct: numeric('margin_impact_pct', { precision: 9, scale: 4 }),
    revisedQuotationId: uuid('revised_quotation_id'),
    approvalRequestId: uuid('approval_request_id'),
    customerDecision: text('customer_decision', { enum: CHANGE_REQUEST_CUSTOMER_DECISIONS }),
    customerDecidedAt: timestamp('customer_decided_at', { withTimezone: true }),
    customerDecidedBy: uuid('customer_decided_by'),
    descopeMode: text('descope_mode', { enum: CHANGE_REQUEST_DESCOPE_MODES }),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    appliedBy: uuid('applied_by'),
    withdrawnReason: text('withdrawn_reason'),
    documentIds: uuid('document_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_change_requests_tenant_id_unique').on(t.tenantId, t.id),
    unique('project_change_requests_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('project_change_requests_tenant_org_project_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.id,
    ),
    unique('project_change_requests_tenant_org_number_unique').on(
      t.tenantId,
      t.organizationId,
      t.number,
    ),
    foreignKey({
      name: 'project_change_requests_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'project_change_requests_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'project_change_requests_requested_by_user_fk',
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'project_change_requests_addendum_document_fk',
      columns: [t.tenantId, t.organizationId, t.signedAddendumDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'project_change_requests_revised_quotation_fk',
      columns: [t.tenantId, t.organizationId, t.revisedQuotationId],
      foreignColumns: [quotations.tenantId, quotations.organizationId, quotations.id],
    }),
    foreignKey({
      name: 'project_change_requests_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'project_change_requests_customer_decided_by_user_fk',
      columns: [t.tenantId, t.customerDecidedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'project_change_requests_applied_by_user_fk',
      columns: [t.tenantId, t.appliedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'project_change_requests_status_check',
      sql`${t.status} in ('submitted', 'assessing', 'pending_internal_approval', 'pending_customer_approval', 'approved', 'applied', 'rejected', 'withdrawn')`,
    ),
    check('project_change_requests_origin_check', sql`${t.origin} in ('portal', 'staff')`),
    check(
      'project_change_requests_pricing_check',
      sql`${t.pricing} IS NULL OR ${t.pricing} in ('priced', 'non_priced')`,
    ),
    check(
      'project_change_requests_text_check',
      sql`length(btrim(${t.title})) BETWEEN 1 AND 200 AND length(btrim(${t.description})) > 0 AND length(btrim(${t.reason})) > 0`,
    ),
    check(
      'project_change_requests_priced_fields_check',
      sql`COALESCE(${t.pricing} = 'priced', false) = (${t.currency} IS NOT NULL) AND (${t.currency} IS NULL) = (${t.amount} IS NULL) AND (${t.amount} IS NULL) = (${t.fxRate} IS NULL) AND (${t.fxRate} IS NULL) = (${t.nprEquivalent} IS NULL)`,
    ),
    check(
      'project_change_requests_currency_check',
      sql`${t.currency} IS NULL OR ${t.currency} in ('NPR', 'INR', 'USD')`,
    ),
    check(
      'project_change_requests_amount_check',
      sql`${t.amount} IS NULL OR (${t.amount} <> 0 AND sign(${t.amount}) = sign(${t.nprEquivalent}))`,
    ),
    check('project_change_requests_fx_rate_check', sql`${t.fxRate} IS NULL OR ${t.fxRate} > 0`),
    check(
      'project_change_requests_npr_check',
      sql`${t.currency} IS NULL OR CASE WHEN ${t.currency} = 'NPR' THEN ${t.fxRate} = 1 AND ${t.nprEquivalent} = ${t.amount} ELSE ${t.nprEquivalent} = round(${t.amount} * ${t.fxRate}, 2) END`,
    ),
    check(
      'project_change_requests_addendum_check',
      sql`${t.requiresSignedAddendum} = COALESCE(abs(${t.nprEquivalent}) > 100000, false)`,
    ),
    check(
      'project_change_requests_addendum_document_check',
      sql`NOT ${t.requiresSignedAddendum} OR ${t.status} IN ('submitted', 'assessing', 'rejected', 'withdrawn') OR ${t.signedAddendumDocumentId} IS NOT NULL`,
    ),
    check(
      'project_change_requests_assessed_check',
      sql`${t.status} IN ('submitted', 'assessing', 'rejected', 'withdrawn') OR ${t.pricing} IS NOT NULL`,
    ),
    check(
      'project_change_requests_effort_check',
      sql`${t.effortHours} IS NULL OR ${t.effortHours} >= 0`,
    ),
    check(
      'project_change_requests_timeline_check',
      sql`${t.timelineImpactDays} IS NULL OR ${t.timelineImpactDays} BETWEEN -3650 AND 3650`,
    ),
    check(
      'project_change_requests_customer_decision_check',
      sql`${t.customerDecision} IS NULL OR ${t.customerDecision} in ('pending', 'approved', 'rejected')`,
    ),
    check(
      'project_change_requests_descope_mode_check',
      sql`${t.descopeMode} IS NULL OR (${t.descopeMode} in ('reduce_planned_lines', 'credit_note') AND COALESCE(${t.amount} < 0, false))`,
    ),
    check(
      'project_change_requests_applied_check',
      sql`(${t.status} = 'applied') = (${t.appliedAt} IS NOT NULL)`,
    ),
    check(
      'project_change_requests_withdrawn_check',
      sql`${t.status} <> 'withdrawn' OR COALESCE(length(btrim(${t.withdrawnReason})), 0) > 0`,
    ),
    check('project_change_requests_version_check', sql`${t.version} >= 1`),
    index('project_change_requests_tenant_org_project_status_idx').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.status,
    ),
  ],
);

export const uatSessions = appSchema.table(
  'uat_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    milestoneId: uuid('milestone_id'),
    title: text('title').notNull(),
    status: text('status', { enum: UAT_SESSION_STATUSES }).notNull().default('draft'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentBy: uuid('sent_by'),
    signedOffAt: timestamp('signed_off_at', { withTimezone: true }),
    signedOffBy: uuid('signed_off_by'),
    signOffComment: text('sign_off_comment'),
    signedDocumentId: uuid('signed_document_id'),
    documentIds: uuid('document_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uat_sessions_tenant_id_unique').on(t.tenantId, t.id),
    unique('uat_sessions_tenant_org_id_unique').on(t.tenantId, t.organizationId, t.id),
    unique('uat_sessions_tenant_org_project_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.id,
    ),
    foreignKey({
      name: 'uat_sessions_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'uat_sessions_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'uat_sessions_milestone_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.milestoneId],
      foreignColumns: [
        projectMilestones.tenantId,
        projectMilestones.organizationId,
        projectMilestones.projectId,
        projectMilestones.id,
      ],
    }),
    foreignKey({
      name: 'uat_sessions_sent_by_user_fk',
      columns: [t.tenantId, t.sentBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'uat_sessions_signed_off_by_user_fk',
      columns: [t.tenantId, t.signedOffBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'uat_sessions_signed_document_fk',
      columns: [t.tenantId, t.organizationId, t.signedDocumentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    check('uat_sessions_title_check', sql`length(btrim(${t.title})) BETWEEN 1 AND 200`),
    check(
      'uat_sessions_status_check',
      sql`${t.status} in ('draft', 'sent_to_customer', 'accepted', 'accepted_with_observations', 'rejected')`,
    ),
    check('uat_sessions_sent_check', sql`(${t.status} = 'draft') = (${t.sentAt} IS NULL)`),
    check(
      'uat_sessions_signed_off_check',
      sql`(${t.status} IN ('accepted', 'accepted_with_observations', 'rejected')) = (${t.signedOffAt} IS NOT NULL) AND (${t.signedOffAt} IS NULL) = (${t.signedOffBy} IS NULL)`,
    ),
    check('uat_sessions_version_check', sql`${t.version} >= 1`),
  ],
);

export const uatTestCases = appSchema.table(
  'uat_test_cases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    uatSessionId: uuid('uat_session_id').notNull(),
    seq: integer('seq').notNull(),
    title: text('title').notNull(),
    steps: text('steps'),
    expectedResult: text('expected_result'),
    result: text('result', { enum: UAT_TEST_CASE_RESULTS }).notNull().default('not_run'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uat_test_cases_tenant_id_unique').on(t.tenantId, t.id),
    unique('uat_test_cases_tenant_org_session_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.uatSessionId,
      t.id,
    ),
    unique('uat_test_cases_tenant_org_session_seq_unique').on(
      t.tenantId,
      t.organizationId,
      t.uatSessionId,
      t.seq,
    ),
    foreignKey({
      name: 'uat_test_cases_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'uat_test_cases_session_fk',
      columns: [t.tenantId, t.organizationId, t.uatSessionId],
      foreignColumns: [uatSessions.tenantId, uatSessions.organizationId, uatSessions.id],
    }),
    check('uat_test_cases_seq_check', sql`${t.seq} >= 1`),
    check('uat_test_cases_title_check', sql`length(btrim(${t.title})) BETWEEN 1 AND 300`),
    check('uat_test_cases_result_check', sql`${t.result} in ('not_run', 'passed', 'failed')`),
  ],
);

export const uatWaivers = appSchema.table(
  'uat_waivers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    uatSessionId: uuid('uat_session_id').notNull(),
    reason: text('reason').notNull(),
    amountNpr: numeric('amount_npr', { precision: 18, scale: 2 }).notNull(),
    criticalCount: integer('critical_count').notNull(),
    status: text('status', { enum: UAT_WAIVER_STATUSES }).notNull().default('pending'),
    approvalRequestId: uuid('approval_request_id'),
    requestedBy: uuid('requested_by').notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uat_waivers_tenant_id_unique').on(t.tenantId, t.id),
    unique('uat_waivers_tenant_org_session_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.uatSessionId,
      t.id,
    ),
    foreignKey({
      name: 'uat_waivers_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'uat_waivers_session_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.uatSessionId],
      foreignColumns: [
        uatSessions.tenantId,
        uatSessions.organizationId,
        uatSessions.projectId,
        uatSessions.id,
      ],
    }),
    foreignKey({
      name: 'uat_waivers_approval_request_fk',
      columns: [t.tenantId, t.organizationId, t.approvalRequestId],
      foreignColumns: [
        approvalRequests.tenantId,
        approvalRequests.organizationId,
        approvalRequests.id,
      ],
    }),
    foreignKey({
      name: 'uat_waivers_requested_by_user_fk',
      columns: [t.tenantId, t.requestedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check('uat_waivers_reason_check', sql`length(btrim(${t.reason})) BETWEEN 1 AND 2000`),
    check('uat_waivers_amount_check', sql`${t.amountNpr} >= 0`),
    check('uat_waivers_critical_count_check', sql`${t.criticalCount} >= 1`),
    check(
      'uat_waivers_status_check',
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn')`,
    ),
    check(
      'uat_waivers_decided_check',
      sql`(${t.status} IN ('approved', 'rejected')) = (${t.decidedAt} IS NOT NULL)`,
    ),
    check(
      'uat_waivers_approved_check',
      sql`${t.status} <> 'approved' OR ${t.approvalRequestId} IS NOT NULL`,
    ),
    check('uat_waivers_version_check', sql`${t.version} >= 1`),
  ],
);

export const uatObservations = appSchema.table(
  'uat_observations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    uatSessionId: uuid('uat_session_id').notNull(),
    testCaseId: uuid('test_case_id'),
    severity: text('severity', { enum: UAT_SEVERITIES }).notNull(),
    status: text('status', { enum: UAT_OBSERVATION_STATUSES }).notNull().default('open'),
    description: text('description').notNull(),
    waiverId: uuid('waiver_id'),
    raisedBy: uuid('raised_by'),
    documentIds: uuid('document_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uat_observations_tenant_id_unique').on(t.tenantId, t.id),
    unique('uat_observations_tenant_org_session_id_unique').on(
      t.tenantId,
      t.organizationId,
      t.uatSessionId,
      t.id,
    ),
    foreignKey({
      name: 'uat_observations_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'uat_observations_session_fk',
      columns: [t.tenantId, t.organizationId, t.uatSessionId],
      foreignColumns: [uatSessions.tenantId, uatSessions.organizationId, uatSessions.id],
    }),
    foreignKey({
      name: 'uat_observations_test_case_fk',
      columns: [t.tenantId, t.organizationId, t.uatSessionId, t.testCaseId],
      foreignColumns: [
        uatTestCases.tenantId,
        uatTestCases.organizationId,
        uatTestCases.uatSessionId,
        uatTestCases.id,
      ],
    }),
    foreignKey({
      name: 'uat_observations_waiver_fk',
      columns: [t.tenantId, t.organizationId, t.uatSessionId, t.waiverId],
      foreignColumns: [
        uatWaivers.tenantId,
        uatWaivers.organizationId,
        uatWaivers.uatSessionId,
        uatWaivers.id,
      ],
    }),
    foreignKey({
      name: 'uat_observations_raised_by_user_fk',
      columns: [t.tenantId, t.raisedBy],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'uat_observations_severity_check',
      sql`${t.severity} in ('critical', 'major', 'minor', 'cosmetic')`,
    ),
    check(
      'uat_observations_status_check',
      sql`${t.status} in ('open', 'fixed', 'waived', 'closed')`,
    ),
    check(
      'uat_observations_description_check',
      sql`length(btrim(${t.description})) BETWEEN 1 AND 10000`,
    ),
    check(
      'uat_observations_waived_check',
      sql`${t.status} <> 'waived' OR ${t.waiverId} IS NOT NULL`,
    ),
    check('uat_observations_version_check', sql`${t.version} >= 1`),
    index('uat_observations_open_critical_idx')
      .on(t.tenantId, t.organizationId, t.uatSessionId)
      .where(sql`${t.severity} = 'critical' AND ${t.status} = 'open'`),
  ],
);

/**
 * The observations a waiver covers (RequestUatWaiverBody.observationIds), all of its own session. Written while the
 * waiver is pending with no approval request, and frozen from then on (uat_waiver_observations_guard in the SQL).
 */
export const uatWaiverObservations = appSchema.table(
  'uat_waiver_observations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    uatSessionId: uuid('uat_session_id').notNull(),
    waiverId: uuid('waiver_id').notNull(),
    observationId: uuid('observation_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uat_waiver_observations_tenant_id_unique').on(t.tenantId, t.id),
    unique('uat_waiver_observations_tenant_org_waiver_observation_unique').on(
      t.tenantId,
      t.organizationId,
      t.waiverId,
      t.observationId,
    ),
    foreignKey({
      name: 'uat_waiver_observations_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'uat_waiver_observations_waiver_fk',
      columns: [t.tenantId, t.organizationId, t.uatSessionId, t.waiverId],
      foreignColumns: [
        uatWaivers.tenantId,
        uatWaivers.organizationId,
        uatWaivers.uatSessionId,
        uatWaivers.id,
      ],
    }),
    foreignKey({
      name: 'uat_waiver_observations_observation_fk',
      columns: [t.tenantId, t.organizationId, t.uatSessionId, t.observationId],
      foreignColumns: [
        uatObservations.tenantId,
        uatObservations.organizationId,
        uatObservations.uatSessionId,
        uatObservations.id,
      ],
    }),
    index('uat_waiver_observations_tenant_org_observation_idx').on(
      t.tenantId,
      t.organizationId,
      t.observationId,
    ),
  ],
);

export const projectPortalComments = appSchema.table(
  'project_portal_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    authorUserId: uuid('author_user_id').notNull(),
    authorKind: text('author_kind', { enum: PORTAL_AUTHOR_KINDS }).notNull(),
    body: text('body').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_portal_comments_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'project_portal_comments_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'project_portal_comments_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'project_portal_comments_author_user_fk',
      columns: [t.tenantId, t.authorUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    check(
      'project_portal_comments_author_kind_check',
      sql`${t.authorKind} in ('customer', 'staff')`,
    ),
    check('project_portal_comments_body_check', sql`length(btrim(${t.body})) BETWEEN 1 AND 10000`),
    index('project_portal_comments_tenant_org_project_idx').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.createdAt,
    ),
  ],
);

export const projectSharedDocuments = appSchema.table(
  'project_shared_documents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    organizationId: uuid('organization_id').notNull(),
    projectId: uuid('project_id').notNull(),
    documentId: uuid('document_id').notNull(),
    kind: text('kind', { enum: PROJECT_SHARED_DOCUMENT_KINDS }).notNull(),
    sharedBy: text('shared_by', { enum: PORTAL_AUTHOR_KINDS }).notNull(),
    sharedByUserId: uuid('shared_by_user_id').notNull(),
    changeRequestId: uuid('change_request_id'),
    uatSessionId: uuid('uat_session_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('project_shared_documents_tenant_id_unique').on(t.tenantId, t.id),
    unique('project_shared_documents_tenant_org_project_document_unique').on(
      t.tenantId,
      t.organizationId,
      t.projectId,
      t.documentId,
    ),
    foreignKey({
      name: 'project_shared_documents_tenant_org_fk',
      columns: [t.tenantId, t.organizationId],
      foreignColumns: [organizations.tenantId, organizations.id],
    }),
    foreignKey({
      name: 'project_shared_documents_project_fk',
      columns: [t.tenantId, t.organizationId, t.projectId],
      foreignColumns: [projects.tenantId, projects.organizationId, projects.id],
    }),
    foreignKey({
      name: 'project_shared_documents_document_fk',
      columns: [t.tenantId, t.organizationId, t.documentId],
      foreignColumns: [documents.tenantId, documents.organizationId, documents.id],
    }),
    foreignKey({
      name: 'project_shared_documents_shared_by_user_fk',
      columns: [t.tenantId, t.sharedByUserId],
      foreignColumns: [users.tenantId, users.id],
    }),
    foreignKey({
      name: 'project_shared_documents_change_request_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.changeRequestId],
      foreignColumns: [
        projectChangeRequests.tenantId,
        projectChangeRequests.organizationId,
        projectChangeRequests.projectId,
        projectChangeRequests.id,
      ],
    }),
    foreignKey({
      name: 'project_shared_documents_uat_session_fk',
      columns: [t.tenantId, t.organizationId, t.projectId, t.uatSessionId],
      foreignColumns: [
        uatSessions.tenantId,
        uatSessions.organizationId,
        uatSessions.projectId,
        uatSessions.id,
      ],
    }),
    check(
      'project_shared_documents_kind_check',
      sql`${t.kind} in ('purchase_order', 'acceptance_evidence', 'change_request_file', 'uat_feedback', 'deliverable', 'other')`,
    ),
    check('project_shared_documents_shared_by_check', sql`${t.sharedBy} in ('customer', 'staff')`),
  ],
);
