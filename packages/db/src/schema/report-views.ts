// Drizzle views for migrations 0855 (unit C03) and 0915 (unit C04). Read only; the SQL is the source of truth
// (report-views-schema.test.ts, report-view-approval-aging-schema.test.ts).
import { char, date, integer, numeric, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { LEAD_SOURCES, OPPORTUNITY_STAGES } from './crm.js';
import { appSchema } from './platform.js';
import { QUOTATION_STATUSES } from './quotations.js';

export const rptPipeline = appSchema
  .view('rpt_pipeline', {
    tenantId: uuid('tenant_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    opportunityId: uuid('opportunity_id').notNull(),
    stage: text('stage', { enum: OPPORTUNITY_STAGES }).notNull(),
    ownerUserId: uuid('owner_user_id'),
    departmentId: uuid('department_id'),
    currency: char('currency', { length: 3 }).notNull(),
    value: numeric('value', { precision: 18, scale: 2 }),
    expectedCloseMonth: date('expected_close_month', { mode: 'string' }),
    source: text('source', { enum: LEAD_SOURCES }),
    daysInStage: integer('days_in_stage').notNull(),
  })
  .existing();

export const rptQuotations = appSchema
  .view('rpt_quotations', {
    tenantId: uuid('tenant_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    quotationId: uuid('quotation_id').notNull(),
    number: text('number').notNull(),
    status: text('status', { enum: QUOTATION_STATUSES }).notNull(),
    ownerUserId: uuid('owner_user_id'),
    departmentId: uuid('department_id'),
    currency: char('currency', { length: 3 }).notNull(),
    total: numeric('total', { precision: 18, scale: 2 }).notNull(),
    amountNpr: numeric('amount_npr', { precision: 18, scale: 2 }),
    issueDate: date('issue_date', { mode: 'string' }).notNull(),
    validUntil: date('valid_until', { mode: 'string' }).notNull(),
    daysToExpiry: integer('days_to_expiry').notNull(),
  })
  .existing();

// Migration 0915 (unit C04). Read only; the SQL is the source of truth (report-view-approval-aging-schema.test.ts).
export const rptApprovalAging = appSchema
  .view('rpt_approval_aging', {
    tenantId: uuid('tenant_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    requestId: uuid('request_id').notNull(),
    documentType: text('document_type').notNull(),
    documentNumber: text('document_number').notNull(),
    currentSeq: integer('current_seq').notNull(),
    targetKind: text('target_kind', { enum: ['user', 'group', 'role'] }).notNull(),
    target: text('target').notNull(),
    requesterUserId: uuid('requester_user_id').notNull(),
    waitingSince: timestamp('waiting_since', { withTimezone: true }).notNull(),
    hoursWaiting: numeric('hours_waiting', { precision: 10, scale: 2 }).notNull(),
    amountNpr: numeric('amount_npr', { precision: 18, scale: 2 }),
  })
  .existing();
