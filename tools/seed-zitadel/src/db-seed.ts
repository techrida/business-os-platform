// Seed kernel authorization, approval workflows for sales and procurement, and reference data.
// Every write declares the seed actor; re-seeding is idempotent.
//
// Raw SQL on purpose: this tool runs as the table owner and must not depend on the API's Drizzle
// schema. Every statement is idempotent, and `seedKernelRows` returns 0 on a second run.
import {
  DEFAULT_ROLE_PERMISSIONS,
  REQUIRED_VENDOR_CHECKLIST_KEYS,
  VENDOR_CHECKLIST_ITEM_KEYS,
  MEMO_APPROVER_DEFAULT_SPEC,
  MEMO_APPROVER_DOCUMENT_TYPE,
  WorkflowSpecSchema,
  type WorkflowSpec,
} from '@bos/contracts';
import type pg from 'pg';

import { EXTRA_VENDORS, ORG_NAMES, PERSONAS, personaUsername } from './personas.js';
import {
  DEV_CUSTOMER_NAME_NORM,
  DEV_FOREIGN_CUSTOMER_NAME,
  DEV_FOREIGN_CUSTOMER_NAME_NORM,
} from './demo-names.js';
import {
  ATTENDANCE_CORRECTION_WORKFLOW_SPEC,
  CHANGE_REQUEST_WORKFLOW_SPEC,
  LEAVE_REQUEST_WORKFLOW_SPEC,
  MATCH_EXCEPTION_WORKFLOW_SPEC,
  PAYMENT_REQUEST_WORKFLOW_SPEC,
  PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC,
  PROJECT_BUDGET_WORKFLOW_SPEC,
  PROJECT_CANCELLATION_WORKFLOW_SPEC,
  UAT_WAIVER_WORKFLOW_SPEC,
  EMERGENCY_REVIEW_WORKFLOW_SPEC,
  EXPENSE_CLAIM_WORKFLOW_SPEC,
  PO_AMENDMENT_WORKFLOW_SPEC,
  PO_VENDOR_CHANGE_WORKFLOW_SPEC,
  PR_COMMITMENT_WORKFLOW_SPEC,
  PURCHASE_REQUEST_WORKFLOW_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC_V2,
  VENDOR_BILL_WORKFLOW_SPEC,
  ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC,
  ASSET_DISPOSAL_WORKFLOW_SPEC,
  BANK_RECONCILIATION_WORKFLOW_SPEC,
  EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC,
  FX_RATE_CORRECTION_WORKFLOW_SPEC,
  FX_REVALUATION_WORKFLOW_SPEC,
  GL_CONFIG_CHANGE_WORKFLOW_SPEC,
  GL_MANUAL_JOURNAL_WORKFLOW_SPEC,
  GL_PERIOD_REOPEN_WORKFLOW_SPEC,
  GL_RULE_SET_WORKFLOW_SPEC,
  PAYROLL_RUN_WORKFLOW_SPEC,
  TRAVEL_ADVANCE_WORKFLOW_SPEC,
  CONTRACT_VERSION_WORKFLOW_SPEC,
  STOCK_ADJUSTMENT_WORKFLOW_SPEC,
} from './workflow-specs.js';

// The P4 and P5 specs live in `workflow-specs.ts` (word-for-word copies; a test in apps/api pins them to the API's).
export {
  ATTENDANCE_CORRECTION_WORKFLOW_SPEC,
  CHANGE_REQUEST_WORKFLOW_SPEC,
  LEAVE_REQUEST_WORKFLOW_SPEC,
  MATCH_EXCEPTION_WORKFLOW_SPEC,
  PAYMENT_REQUEST_WORKFLOW_SPEC,
  PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC,
  PROJECT_BUDGET_WORKFLOW_SPEC,
  PROJECT_CANCELLATION_WORKFLOW_SPEC,
  TRAVEL_ADVANCE_WORKFLOW_SPEC,
  UAT_WAIVER_WORKFLOW_SPEC,
  EMERGENCY_REVIEW_WORKFLOW_SPEC,
  EXPENSE_CLAIM_WORKFLOW_SPEC,
  PO_AMENDMENT_WORKFLOW_SPEC,
  PO_VENDOR_CHANGE_WORKFLOW_SPEC,
  PR_COMMITMENT_WORKFLOW_SPEC,
  PURCHASE_REQUEST_WORKFLOW_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC_V2,
  VENDOR_BILL_WORKFLOW_SPEC,
};

export interface SeedScope {
  tenantId: string;
  organizationId: string;
  correlationId: string;
}

/**
 * Declares who is writing, for the audit trigger. `is_local=true` ties the settings to the open
 * transaction, so they vanish on COMMIT/ROLLBACK and cannot leak to the next statement on a pooled
 * connection. Call it only after BEGIN: outside a transaction `is_local` would last one statement.
 */
export async function setSeedActor(client: pg.ClientBase, scope: SeedScope): Promise<void> {
  await client.query(
    `SELECT set_config('bos.tenant_id', $1, true),
            set_config('bos.organization_id', $2, true),
            set_config('bos.actor_kind', $3, true),
            set_config('bos.actor_id', $4, true),
            set_config('bos.correlation_id', $5, true),
            set_config('bos.ip', $6, true),
            set_config('bos.user_agent', $7, true)`,
    [scope.tenantId, scope.organizationId, 'seed', 'seed', scope.correlationId, '', ''],
  );
}

/** v1 of the demo approval route; the thresholds are NPR (the engine compares decimals, not floats). */
export const TEST_MEMO_WORKFLOW_SPEC: unknown = {
  documentType: 'test_memo',
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'Base route: accountant checks the memo',
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Base route: finance approves' },
  ],
  rules: [
    {
      id: 'mgmt-over-1-lakh',
      when: { field: 'amountNpr', op: 'gt', value: '100000' },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because NPR equivalent exceeds 1,00,000',
      },
      position: 'end',
      reason: 'Amount over NPR 1,00,000',
    },
    {
      id: 'founder-over-10-lakh',
      when: { field: 'amountNpr', op: 'gt', value: '1000000' },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because NPR equivalent exceeds 10,00,000',
      },
      position: 'end',
      reason: 'Amount over NPR 10,00,000',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/**
 * The quotation approval route (P2, with C09's non-standard terms). Per entity, like every workflow (ADR 0027).
 * The facts come from the quotation preview and submit: `amountNpr` (grand total in NPR, a decimal string),
 * `discountApprovalRequired` (the exact strictly-above-12% flag), `nonStandardTerms` (C09: the author ticked
 * "Non-standard terms" or the server detected a deviation) and `effectiveDiscountPct` (only shown in the reason).
 * The conditions engine compares booleans with `===`, so `eq true` is safe. Kept word for word with `v_new` of
 * migration 0861 by a test.
 */
export const QUOTATION_VERSION_WORKFLOW_SPEC: unknown = {
  documentType: 'quotation_version',
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'Base route: accountant checks the quotation',
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Base route: finance approves' },
  ],
  rules: [
    {
      id: 'management',
      when: {
        any: [
          { field: 'amountNpr', op: 'gt', value: '100000' },
          { field: 'discountApprovalRequired', op: 'eq', value: true },
          { field: 'nonStandardTerms', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason:
          'Management approval: above 1,00,000 NPR, a discount above 12% ({effectiveDiscountPct}%) or non-standard terms',
      },
      position: 'end',
      reason: 'Amount over NPR 1,00,000, discount above 12% or terms are non-standard',
    },
    {
      id: 'over-10-lakh',
      when: { field: 'amountNpr', op: 'gt', value: '1000000' },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the NPR amount exceeds 10,00,000',
      },
      position: 'end',
      reason: 'Amount over NPR 10,00,000',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/**
 * The P3 invoice approval route (plan A5) for corrections: Accountant checks, then Finance approves. Per entity, like
 * every workflow (ADR 0027). An entity whose route is empty refuses submit, so nothing is auto-issued.
 */
const invoiceApprovalSpec = (documentType: string, what: string): unknown => ({
  documentType,
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: `Base route: accountant checks the ${what}`,
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Base route: finance approves' },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
});

/**
 * The tax invoice route (F1-Q30, decision D56): an invoice drafted from an approved billing schedule line needs Finance
 * only, because the schedule was approved with its order; a manual invoice keeps Accountant then Finance. The engine
 * only adds steps, so both are rules on an empty base: the Accountant step fires on `fromSchedule` false (the submit
 * fact `invoice.scheduleLineId !== null`), and the Finance step fires on every tax invoice (`kind` is always
 * `tax_invoice` here) and lands after it. Migration 0110 publishes the same spec as the next version for entities still
 * on the original route; keep the two word for word.
 */
export const TAX_INVOICE_WORKFLOW_SPEC: unknown = {
  documentType: 'tax_invoice',
  steps: [],
  rules: [
    {
      id: 'manual-invoice',
      when: { field: 'fromSchedule', op: 'eq', value: false },
      add: {
        id: 'accountant',
        kind: 'role',
        role: 'accountant',
        reason: 'Accountant checks a manual tax invoice',
      },
      position: 'end',
      reason: 'Accountant check: a manual invoice, not from an approved billing schedule',
    },
    {
      id: 'finance-approves',
      when: { field: 'kind', op: 'eq', value: 'tax_invoice' },
      add: {
        id: 'finance',
        kind: 'role',
        role: 'finance',
        reason: 'Finance approves every tax invoice',
      },
      position: 'end',
      reason: 'Finance approves every tax invoice',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};
export const CREDIT_NOTE_WORKFLOW_SPEC: unknown = invoiceApprovalSpec('credit_note', 'credit note');
export const DEBIT_NOTE_WORKFLOW_SPEC: unknown = invoiceApprovalSpec('debit_note', 'debit note');

/** The INR to NPR peg is fixed by Nepal Rastra Bank, so it is data, not code (plan section 3). */
const INR_PEG_RATE = '1.6';
/** Earliest date, so a "latest rate on or before the document date" lookup always finds the peg. */
const INR_PEG_DATE = '2000-01-01';

async function founderRemovedDefaults(
  client: pg.ClientBase,
  scope: SeedScope,
): Promise<Set<string>> {
  const existing = await client.query<{ role_key: string; permission: string }>(
    'SELECT role_key, permission FROM app.role_permissions WHERE tenant_id = $1',
    [scope.tenantId],
  );
  if (existing.rows.length === 0) return new Set();

  const existingPairs = new Set(existing.rows.map((row) => `${row.role_key}|${row.permission}`));
  const missingRoles: string[] = [];
  const missingPermissions: string[] = [];
  for (const [roleKey, grants] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    for (const [permission, permissionScope] of Object.entries(grants)) {
      if (permissionScope === undefined || existingPairs.has(`${roleKey}|${permission}`)) continue;
      missingRoles.push(roleKey);
      missingPermissions.push(permission);
    }
  }
  if (missingRoles.length === 0) return new Set();

  const latestEvents = await client.query<{
    role_key: string;
    permission: string;
    action: string;
    actor_kind: string;
  }>(
    `SELECT DISTINCT ON (k.role_key, k.permission)
            k.role_key, k.permission, e.action, e.actor_kind
       FROM unnest($2::text[], $3::text[]) AS k(role_key, permission)
       JOIN audit.audit_events e
         ON e.tenant_id = $1
        AND e.entity_type = 'role_permissions'
        AND coalesce(e.after ->> 'role_key', e.before ->> 'role_key') = k.role_key
        AND coalesce(e.after ->> 'permission', e.before ->> 'permission') = k.permission
      ORDER BY k.role_key, k.permission, e.id DESC`,
    [scope.tenantId, missingRoles, missingPermissions],
  );

  return new Set(
    latestEvents.rows
      .filter((row) => row.action === 'role_permissions.delete' && row.actor_kind !== 'seed')
      .map((row) => `${row.role_key}|${row.permission}`),
  );
}

async function seedRolePermissions(client: pg.ClientBase, scope: SeedScope): Promise<number> {
  let changed = 0;
  const removed = await founderRemovedDefaults(client, scope);
  const keptRoles: string[] = [];
  const keptPermissions: string[] = [];
  for (const [roleKey, grants] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    for (const [permission, permissionScope] of Object.entries(grants)) {
      keptRoles.push(roleKey);
      keptPermissions.push(permission);
      if (removed.has(`${roleKey}|${permission}`)) continue;
      // access#5: a default the Founder removed in Settings > Access stays removed; the audit trail is the only record of a removal.
      // WHERE ... IS DISTINCT FROM makes an unchanged row a no-op, so rowCount is 0 on a re-run.
      const result = await client.query(
        `INSERT INTO app.role_permissions (tenant_id, role_key, permission, scope, seeded)
         VALUES ($1, $2, $3, $4, true)
         ON CONFLICT (tenant_id, role_key, permission) DO UPDATE
           SET scope = EXCLUDED.scope
           WHERE role_permissions.scope IS DISTINCT FROM EXCLUDED.scope
             AND role_permissions.seeded
         RETURNING id`,
        [scope.tenantId, roleKey, permission, permissionScope],
      );
      changed += result.rowCount ?? 0;
    }
  }
  // Review R25: a grant dropped from the defaults must also leave the table, or it keeps granting
  // forever. P1 has no roles editor, so every row in this tenant came from an earlier seed run. The
  // keep-list goes in as two parallel arrays (rows a Founder made, seeded = false, are never touched); once the stale rows are gone a re-run deletes nothing.
  const stale = await client.query(
    `DELETE FROM app.role_permissions
     WHERE tenant_id = $1
       AND seeded
       AND (role_key, permission) NOT IN (SELECT * FROM unnest($2::text[], $3::text[]))
     RETURNING id`,
    [scope.tenantId, keptRoles, keptPermissions],
  );
  changed += stale.rowCount ?? 0;
  // The API caches grants per authz version; without a bump, running instances keep stale roles.
  if (changed > 0) changed += await bumpAuthzVersion(client, scope);
  return changed;
}

async function bumpAuthzVersion(client: pg.ClientBase, scope: SeedScope): Promise<number> {
  const bump = await client.query(
    `INSERT INTO app.authz_versions (tenant_id, version)
     VALUES ($1, 1)
     ON CONFLICT (tenant_id) DO UPDATE
       SET version = authz_versions.version + 1`,
    [scope.tenantId],
  );
  return bump.rowCount ?? 0;
}

interface WorkflowSeed {
  key: string;
  name: string;
  documentType: string;
  spec: WorkflowSpec;
}

async function seedWorkflow(
  client: pg.ClientBase,
  scope: SeedScope,
  workflow: WorkflowSeed,
): Promise<number> {
  let changed = 0;
  const definition = await client.query(
    `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, organization_id, key) DO NOTHING`,
    [scope.tenantId, scope.organizationId, workflow.key, workflow.name, workflow.documentType],
  );
  changed += definition.rowCount ?? 0;

  const found = await client.query<{ id: string }>(
    `SELECT id FROM app.workflow_definitions
     WHERE tenant_id = $1 AND organization_id = $2 AND key = $3`,
    [scope.tenantId, scope.organizationId, workflow.key],
  );
  const definitionId = found.rows[0]?.id;
  if (!definitionId) throw new Error(`workflow definition ${workflow.key} not found after insert`);

  // A published spec is immutable (a trigger enforces it), so an existing v1 is never rewritten.
  const version = await client.query<{ id: string }>(
    `INSERT INTO app.workflow_versions
       (tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by)
     VALUES ($1, $2, $3, 1, 'published', $4::jsonb, now(), NULL)
     ON CONFLICT (tenant_id, definition_id, version) DO NOTHING
     RETURNING id`,
    [scope.tenantId, scope.organizationId, definitionId, JSON.stringify(workflow.spec)],
  );
  const versionId = version.rows[0]?.id;
  if (versionId) {
    changed += version.rowCount ?? 1;
    const current = await client.query(
      `UPDATE app.workflow_definitions SET current_version_id = $1
       WHERE id = $2 AND current_version_id IS NULL`,
      [versionId, definitionId],
    );
    changed += current.rowCount ?? 0;
  }
  return changed;
}

interface TaxCodeSeed {
  code: string;
  name: string;
  kind: 'vat' | 'exempt' | 'zero';
  rateBp: number;
  creditable: boolean;
}

/** Tenant-level (one list for every entity). Nepal VAT is 13%; exempt and zero-rated carry rate 0. */
const TAX_CODES: readonly TaxCodeSeed[] = [
  { code: 'VAT13', name: 'VAT 13%', kind: 'vat', rateBp: 1300, creditable: true },
  { code: 'EXEMPT', name: 'VAT exempt', kind: 'exempt', rateBp: 0, creditable: false },
  { code: 'ZERO', name: 'Zero-rated', kind: 'zero', rateBp: 0, creditable: false },
];
/** Early enough that any real document date falls inside the first period. */
const TAX_CODE_EFFECTIVE_FROM = '2020-01-01';

async function seedSalesReferences(client: pg.ClientBase, scope: SeedScope): Promise<number> {
  const units = await client.query(
    `INSERT INTO app.sales_units (tenant_id, code)
     SELECT $1::uuid, unnest($2::text[]) WHERE NOT EXISTS (SELECT 1 FROM app.sales_units WHERE tenant_id=$1) ON CONFLICT DO NOTHING`,
    [
      scope.tenantId,
      [
        'pcs',
        'nos',
        'set',
        'box',
        'lot',
        'hour',
        'day',
        'week',
        'month',
        'year',
        'job',
        'visit',
        'kg',
        'm',
        'ltr',
      ],
    ],
  );
  const hardware = await client.query(
    `INSERT INTO app.hs_codes (tenant_id, code, description)
     SELECT $1::uuid, code, description FROM (VALUES
       ('84713000', 'Portable computers'), ('84716000', 'Input/output units'),
       ('84433200', 'Printers'), ('85176200', 'Network equipment'),
       ('85044000', 'Static converters and UPS')) AS hardware(code, description)
     WHERE NOT EXISTS (SELECT 1 FROM app.hs_codes WHERE tenant_id=$1)
     ON CONFLICT (tenant_id, code) DO NOTHING`,
    [scope.tenantId],
  );
  return (units.rowCount ?? 0) + (hardware.rowCount ?? 0);
}

/**
 * Inserts a tax code only when the tenant has no row for that code at all. A rate change is a new
 * period (never an edit), so a re-run must not add a second open-ended period beside a later one, and
 * `tax_codes` has no unique key on the code to hang ON CONFLICT on.
 */
async function seedTaxCodes(client: pg.ClientBase, scope: SeedScope): Promise<number> {
  let changed = 0;
  for (const t of TAX_CODES) {
    const result = await client.query(
      `INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
       SELECT $1::uuid, $2, $3, $4, $5, $6, $7::date
       WHERE NOT EXISTS (
         SELECT 1 FROM app.tax_codes WHERE tenant_id = $1::uuid AND code = $2
       )`,
      [scope.tenantId, t.code, t.name, t.kind, t.rateBp, t.creditable, TAX_CODE_EFFECTIVE_FROM],
    );
    changed += result.rowCount ?? 0;
  }
  return changed;
}

const PAYMENT_TERMS: readonly { code: string; name: string; netDays: number }[] = [
  { code: 'NET30', name: 'Net 30 days', netDays: 30 },
  { code: 'ADVANCE', name: 'Advance payment', netDays: 0 },
];

async function seedPaymentTerms(client: pg.ClientBase, scope: SeedScope): Promise<number> {
  let changed = 0;
  for (const term of PAYMENT_TERMS) {
    const result = await client.query(
      `INSERT INTO app.payment_terms (tenant_id, code, name, net_days, is_active)
       VALUES ($1, $2, $3, $4, true)
       ON CONFLICT (tenant_id, code) DO NOTHING`,
      [scope.tenantId, term.code, term.name, term.netDays],
    );
    changed += result.rowCount ?? 0;
  }
  return changed;
}

/**
 * Withholding (TDS) codes, tenant-level (P3 A4). Seeded at 0 bp until the accountant signs the rates; a rate change
 * is a new period, never an edit. Same insert-if-absent rule as seedTaxCodes, for the same reason.
 */
const WITHHOLDING_CODES: readonly { code: string; name: string }[] = [
  { code: 'TDS_SERVICE', name: 'TDS on services' },
  { code: 'TDS_GOODS', name: 'TDS on goods' },
];

async function seedWithholdingCodes(client: pg.ClientBase, scope: SeedScope): Promise<number> {
  let changed = 0;
  for (const w of WITHHOLDING_CODES) {
    const result = await client.query(
      `INSERT INTO app.withholding_codes (tenant_id, code, name, applies_to, rate_bp, effective_from, is_example)
       SELECT $1::uuid, $2, $3, 'both', 0, $4::date, true
       WHERE NOT EXISTS (
         SELECT 1 FROM app.withholding_codes WHERE tenant_id = $1::uuid AND code = $2
       )`,
      [scope.tenantId, w.code, w.name, TAX_CODE_EFFECTIVE_FROM],
    );
    changed += result.rowCount ?? 0;
  }
  return changed;
}

/** A dev row of app.company_bank_accounts. Fictional: only the last four characters are ever stored. */
export interface DevBankAccount {
  name: string;
  bankName: string;
  last4: string;
  currency: 'NPR' | 'INR' | 'USD';
  status: 'active' | 'retired';
}

/** A dev row of app.expense_accounts. */
export interface DevExpenseAccount {
  code: string;
  name: string;
  status: 'active' | 'retired';
}

/**
 * The entity's own bank accounts for the payment request picker (0143). The retired one is there so the Retired
 * display can be checked by hand.
 */
export const DEV_BANK_ACCOUNTS: readonly DevBankAccount[] = [
  {
    name: 'Operating account',
    bankName: 'Nabil Bank',
    last4: '4821',
    currency: 'NPR',
    status: 'active',
  },
  {
    name: 'Dollar account',
    bankName: 'Standard Chartered Bank Nepal',
    last4: '7305',
    currency: 'USD',
    status: 'active',
  },
  {
    name: 'Old payroll account',
    bankName: 'Global IME Bank',
    last4: '1190',
    currency: 'NPR',
    status: 'retired',
  },
];

/** The accounts bill lines book to (0144); 5800 is retired for the same reason as the old payroll account. */
export const DEV_EXPENSE_ACCOUNTS: readonly DevExpenseAccount[] = [
  { code: '5100', name: 'Office supplies', status: 'active' },
  { code: '5200', name: 'Rent', status: 'active' },
  { code: '5300', name: 'Utilities', status: 'active' },
  { code: '5400', name: 'Travel', status: 'active' },
  { code: '5500', name: 'Professional fees', status: 'active' },
  { code: '5900', name: 'Other expenses', status: 'active' },
  { code: '5800', name: 'Closed project costs', status: 'retired' },
];

/**
 * Seeds the dev bank and expense accounts in the acting entity, for the dev seed only (seedKernelRows runs it only
 * with personas, so production never gets them). Insert only, never update: the 0143/0144 guards
 * freeze the bank, last four, currency and code, and a row someone edited or retired by hand is theirs. A retired
 * row is written retired, with retired_at, in the same insert (the retired_at check needs both).
 *
 * Bank accounts have no unique key, so a row is inserted only when the entity has none with that name, whatever
 * its status; a renamed seeded account is therefore added again on the next run. Expense accounts hang ON CONFLICT
 * on the 0144 unique index (entity plus lower(code)).
 */
async function seedCompanyAccounts(client: pg.ClientBase, scope: SeedScope): Promise<number> {
  let changed = 0;
  for (const bank of DEV_BANK_ACCOUNTS) {
    const result = await client.query(
      `INSERT INTO app.company_bank_accounts
         (tenant_id, organization_id, name, bank_name, last4, currency, status, retired_at)
       SELECT $1::uuid, $2::uuid, $3::text, $4, $5, $6, $7::text,
              CASE WHEN $7::text = 'retired' THEN now() END
       WHERE NOT EXISTS (
         SELECT 1 FROM app.company_bank_accounts
         WHERE tenant_id = $1::uuid AND organization_id = $2::uuid
           AND lower(btrim(name)) = lower(btrim($3::text))
       )`,
      [
        scope.tenantId,
        scope.organizationId,
        bank.name,
        bank.bankName,
        bank.last4,
        bank.currency,
        bank.status,
      ],
    );
    changed += result.rowCount ?? 0;
  }
  for (const account of DEV_EXPENSE_ACCOUNTS) {
    const result = await client.query(
      `INSERT INTO app.expense_accounts (tenant_id, organization_id, code, name, status, retired_at)
       VALUES ($1, $2, $3, $4, $5::text, CASE WHEN $5::text = 'retired' THEN now() END)
       ON CONFLICT (tenant_id, organization_id, lower(code)) DO NOTHING`,
      [scope.tenantId, scope.organizationId, account.code, account.name, account.status],
    );
    changed += result.rowCount ?? 0;
  }
  return changed;
}

async function seedInrPeg(client: pg.ClientBase, scope: SeedScope): Promise<number> {
  const result = await client.query(
    `INSERT INTO app.fx_rates (tenant_id, currency, rate_npr, source, rate_date)
     VALUES ($1, 'INR', $2, 'NRB peg', $3)
     ON CONFLICT (tenant_id, currency, rate_date, revision) DO NOTHING`,
    [scope.tenantId, INR_PEG_RATE, INR_PEG_DATE],
  );
  return result.rowCount ?? 0;
}

/**
 * A dev persona as the seed knows it after the ZITADEL step: its stable key, the ZITADEL user id (the token
 * `sub`, which is `app.users.zitadel_user_id`), its login name and its display name.
 */
export interface DevPersona {
  personaKey: string;
  zitadelUserId: string;
  email: string;
  displayName: string;
}

/** The dev procurement flows need these people to exist as rows before anyone has logged in. */
const VENDOR_CREATOR_KEY = 'procurement';
const VENDOR_APPROVER_KEY = 'management';
const DEPARTMENT_HEAD_KEY = 'depthead';
const RECEIPT_CONFIRMER_KEY = 'warehouse';

/** A membership level (app.user_entities.level, D50). */
type DevLevel = 'staff' | 'manager' | 'head';

interface DevDepartment {
  name: string;
  /** The persona named in departments.head_user_id; it is also filed below at level head. */
  headKey: string;
  members: readonly { key: string; level: DevLevel }[];
}

/**
 * The dev departments and who is filed in which at what level. Operations serves the procurement flows (the PR
 * route ends at its head, AD10); Sales and Marketing have a person at every level so the D50/D51 access model can
 * be tried by switching user. Matched like the 0086 unique index (active, name without case or outer spaces), so a
 * department made by an earlier run or by hand in Settings is reused rather than duplicated.
 */
export const DEV_DEPARTMENTS: readonly DevDepartment[] = [
  {
    name: 'Operations',
    headKey: DEPARTMENT_HEAD_KEY,
    members: [
      { key: VENDOR_CREATOR_KEY, level: 'staff' },
      { key: DEPARTMENT_HEAD_KEY, level: 'head' },
    ],
  },
  {
    name: 'Sales',
    headKey: 'saleshead',
    members: [
      { key: 'sales', level: 'staff' },
      { key: 'sales2', level: 'staff' },
      { key: 'salesmgr', level: 'manager' },
      { key: 'saleshead', level: 'head' },
    ],
  },
  {
    name: 'Marketing',
    headKey: 'marketinghead',
    members: [
      { key: 'marketing', level: 'staff' },
      { key: 'marketingmgr', level: 'manager' },
      { key: 'marketinghead', level: 'head' },
    ],
  },
];
/** A nine-digit Nepal PAN (parties_pan_vat_no_check). Fictional: the dev vendor is not a real company. */
export const DEV_VENDOR_PAN = '123456789';
/**
 * CUST-DEV's nine-digit Nepal PAN. A domestic customer used for tax invoices and quotations must carry a valid PAN and
 * address on `app.parties` so the Q-5 action gate lets those flows run. Fictional, like every seeded value.
 */
export const DEV_CUSTOMER_PAN = '601234567';
/** The vendor party the tenancy step creates (SEED_PARTIES.vendor in index.ts; a test pins the two together). */
export const DEV_VENDOR_PARTY_CODE = 'VEND-DEV';
const DEV_VENDOR_TERM = 'NET30';
/** The customer party the tenancy step creates (SEED_PARTIES.customer in index.ts; a test pins the two together). */
export const DEV_CUSTOMER_PARTY_CODE = 'CUST-DEV';
export { DEV_CUSTOMER_NAME_NORM };
const DEV_CUSTOMER_OWNER_KEY = 'sales';
const DEV_CUSTOMER_TERM = 'NET30';
const DEV_CUSTOMER_CONTACT_NAME = 'Dev Customer';
const DEV_CUSTOMER_CONTACT_EMAIL = personaUsername('customer');
/** CUST-DEV's address (0981: identity fields live on app.parties). */
const DEV_CUSTOMER_ADDRESS = { line: 'Durbar Marg 1', city: 'Kathmandu', country: 'NP' } as const;
/** VEND-DEV's address (optional on a vendor; both lines or neither). Its country is the vendor's, NP. */
const DEV_VENDOR_ADDRESS = { line: 'Teku Road 4', city: 'Kathmandu' } as const;

/**
 * The organization identity of a party, all on `app.parties` since 0981 (the role profiles keep none of these).
 * `kind` is the legal form: company | proprietor | foreign. A foreign party's country is never NP (parties_foreign_country_check).
 */
interface PartyIdentity {
  legalName: string;
  kind: 'company' | 'proprietor' | 'foreign';
  country: string;
  panVatNo: string | null;
  industry: string | null;
  vatRegistered: boolean;
  addressLine: string | null;
  addressCity: string | null;
  defaultCurrency: 'NPR' | 'INR' | 'USD';
}

/**
 * Writes a party's organization identity, only when a value differs: a second run changes no row (and writes no audit
 * event), and a hand edit is kept on a re-run (callers only pass here while the role profile is newly inserted).
 */
async function writePartyIdentity(
  client: pg.ClientBase,
  scope: SeedScope,
  partyId: string,
  identity: PartyIdentity,
): Promise<number> {
  const result = await client.query(
    `UPDATE app.parties p
        SET legal_name = $3, kind = $4, country = $5, pan_vat_no = $6, industry = $7,
            vat_registered = $8, address_line = $9, address_city = $10, default_currency = $11,
            updated_at = now()
      WHERE p.tenant_id = $1::uuid AND p.id = $2::uuid
        AND (p.legal_name, p.kind, p.country, p.pan_vat_no, p.industry, p.vat_registered,
             p.address_line, p.address_city, p.default_currency)
            IS DISTINCT FROM ($3::text, $4::text, $5::char(2), $6::text, $7::text, $8::boolean,
                              $9::text, $10::text, $11::char(3))`,
    [
      scope.tenantId,
      partyId,
      identity.legalName,
      identity.kind,
      identity.country,
      identity.panVatNo,
      identity.industry,
      identity.vatRegistered,
      identity.addressLine,
      identity.addressCity,
      identity.defaultCurrency,
    ],
  );
  return result.rowCount ?? 0;
}

/** A phone row of app.party_contact_phones (0981; replaces customer_contact_phones). Fictional, valid per phoneProblem. */
export interface DevContactPhone {
  country: string;
  e164: string;
  label: 'mobile' | 'work' | 'home' | 'landline';
  isPrimary: boolean;
}

/** CUST-DEV's primary contact has two numbers in two countries: a Nepal mobile (primary) and a US work line. */
export const DEV_CUSTOMER_CONTACT_PHONES: readonly DevContactPhone[] = [
  { country: 'NP', e164: '+9779812345678', label: 'mobile', isPrimary: true },
  { country: 'US', e164: '+14155552671', label: 'work', isPrimary: false },
];

/** The US customer uses the party created for its ZITADEL org when present. */
export const DEV_FOREIGN_CUSTOMER = {
  code: 'CUST-US-DEV',
  name: DEV_FOREIGN_CUSTOMER_NAME,
  nameNorm: DEV_FOREIGN_CUSTOMER_NAME_NORM,
  currency: 'USD',
  address: { line: '500 Market Street, Suite 200', city: 'San Francisco', country: 'US' },
  /** Its primary contact, in the US like the company; the e-mail is stored lower-case. */
  contact: { name: 'Jordan Lee', email: 'jordan.lee@acme-robotics.example' },
} as const;

/**
 * A foreign vendor with an address and a loose tax id (an Indian PAN, not nine digits). Its party is created here
 * too (SEED_PARTIES.foreignVendor in index.ts).
 */
export const DEV_FOREIGN_VENDOR = {
  code: 'VEND-IN-DEV',
  name: 'Mumbai Industrial Supplies Pvt Ltd',
  pan: 'AAACM1234F',
  currency: 'INR',
  address: { line: 'Plot 12, MIDC, Andheri East', city: 'Mumbai', country: 'IN' },
} as const;

/** The personas the dev people step needs, in a fixed order; a missing one is an error, not a skip. */
function devPeople(personas: readonly DevPersona[]): (DevPersona & { role: string })[] {
  const keys = [
    VENDOR_CREATOR_KEY,
    VENDOR_APPROVER_KEY,
    DEPARTMENT_HEAD_KEY,
    RECEIPT_CONFIRMER_KEY,
  ];
  for (const department of DEV_DEPARTMENTS) {
    for (const member of department.members) if (!keys.includes(member.key)) keys.push(member.key);
  }
  return keys.map((key) => {
    const persona = personas.find((p) => p.personaKey === key);
    if (!persona) throw new Error(`dev seed needs persona "${key}" but it was not passed`);
    const role = PERSONAS.find((p) => p.key === key)?.role;
    if (!role) throw new Error(`dev seed: persona "${key}" is not in PERSONAS`);
    return { ...persona, role };
  });
}

/**
 * Dev data that the procurement flows and the access model need: procurement, management, department-head and
 * warehouse users plus the Sales and Marketing people, with a TR membership each; the DEV_DEPARTMENTS with their
 * heads and members filed at their level; and VEND-DEV as an approved vendor with a TR account. The API's user
 * mirror would create the users later (JIT or webhook); the vendor's maker-checker columns and the department
 * heads need real user ids now. Same rules as the mirror: a user is inserted when absent, a membership only when
 * the user has none. Idempotent: a second run changes 0 rows.
 */
async function seedDevPeopleAndVendor(
  client: pg.ClientBase,
  scope: SeedScope,
  personas: readonly DevPersona[],
): Promise<number> {
  const people = devPeople(personas);
  let changed = 0;

  const staffOrg = await client.query<{ id: string }>(
    `SELECT id FROM app.idp_orgs WHERE tenant_id = $1 AND kind = 'staff'`,
    [scope.tenantId],
  );
  const idpOrgId = staffOrg.rows[0]?.id;
  if (!idpOrgId) throw new Error('dev seed: the tenant has no staff app.idp_orgs row');

  for (const person of people) {
    const result = await client.query(
      `INSERT INTO app.users (tenant_id, idp_org_id, zitadel_user_id, email, display_name, status, last_synced_at)
       VALUES ($1, $2, $3, $4, $5, 'active', now())
       ON CONFLICT (zitadel_user_id) DO NOTHING`,
      [scope.tenantId, idpOrgId, person.zitadelUserId, person.email, person.displayName],
    );
    changed += result.rowCount ?? 0;
  }
  const found = await client.query<{ id: string; zitadel_user_id: string }>(
    `SELECT id, zitadel_user_id FROM app.users WHERE tenant_id = $1 AND zitadel_user_id = ANY($2::text[])`,
    [scope.tenantId, people.map((p) => p.zitadelUserId)],
  );
  const userIdOf = (key: string): string => {
    const zitadelUserId = people.find((p) => p.personaKey === key)?.zitadelUserId;
    const id = found.rows.find((r) => r.zitadel_user_id === zitadelUserId)?.id;
    if (!id) throw new Error(`dev seed: no app.users row for persona "${key}" after the insert`);
    return id;
  };

  for (const person of people) {
    const result = await client.query(
      `INSERT INTO app.user_entities (tenant_id, organization_id, user_id, is_default, role_keys)
       SELECT $1::uuid, $2::uuid, $3::uuid, true, $4::text[]
       WHERE NOT EXISTS (
         SELECT 1 FROM app.user_entities WHERE tenant_id = $1::uuid AND user_id = $3::uuid
       )
       ON CONFLICT (tenant_id, organization_id, user_id) DO NOTHING`,
      [scope.tenantId, scope.organizationId, userIdOf(person.personaKey), [person.role]],
    );
    changed += result.rowCount ?? 0;
  }

  let filed = 0;
  for (const department of DEV_DEPARTMENTS) {
    filed += await seedDevDepartment(client, scope, department, userIdOf);
  }
  // The API caches each user's membership (department, level) per authz version, so a refiled person would keep
  // their old reach until the cache expires. Only when something moved: a re-run must still change 0 rows.
  if (filed > 0) filed += await bumpAuthzVersion(client, scope);
  changed += filed;

  // VEND-DEV: the party exists already (the tenancy step upserts it and writes the vendor role). 0981: the vendor
  // profile is slim, and its identity (legal name, PAN, VAT, address, country) is written to app.parties.
  const party = await client.query<{ id: string }>(
    `SELECT p.id FROM app.parties p
      JOIN app.party_roles r
        ON r.tenant_id = p.tenant_id AND r.party_id = p.id AND r.role = $3
     WHERE p.tenant_id = $1 AND p.code = $2`,
    [scope.tenantId, DEV_VENDOR_PARTY_CODE, 'vendor'],
  );
  const partyId = party.rows[0]?.id;
  if (!partyId) throw new Error(`dev seed: vendor party ${DEV_VENDOR_PARTY_CODE} not found`);
  await refuseHeldPan(client, scope, partyId, DEV_VENDOR_PAN, DEV_VENDOR_PARTY_CODE);
  const vendor = await client.query(
    `INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
     VALUES ($1, $2, 'approved', $3::uuid, $4::uuid)
     ON CONFLICT (id) DO NOTHING`,
    [partyId, scope.tenantId, userIdOf(VENDOR_CREATOR_KEY), userIdOf(VENDOR_APPROVER_KEY)],
  );
  changed += vendor.rowCount ?? 0;
  // Only while the profile is new: a PAN or address edited by hand is kept on a re-run.
  if ((vendor.rowCount ?? 0) > 0) {
    changed += await writePartyIdentity(client, scope, partyId, {
      legalName: ORG_NAMES.vendor,
      kind: 'company',
      country: 'NP',
      panVatNo: DEV_VENDOR_PAN,
      industry: null,
      vatRegistered: false,
      addressLine: DEV_VENDOR_ADDRESS.line,
      addressCity: DEV_VENDOR_ADDRESS.city,
      defaultCurrency: 'NPR',
    });
  }
  const account = await client.query(
    `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency, payment_term_id)
     SELECT $1::uuid, $2::uuid, $3::uuid, 'NPR', pt.id
     FROM app.payment_terms pt
     WHERE pt.tenant_id = $1::uuid AND pt.code = $4
     ON CONFLICT (tenant_id, organization_id, vendor_id) DO NOTHING`,
    [scope.tenantId, scope.organizationId, partyId, DEV_VENDOR_TERM],
  );
  changed += account.rowCount ?? 0;

  // CUST-DEV: the party exists already (the tenancy step upserts it and writes the customer role). 0981: the customer
  // profile is slim; its organization identity (legal name, PAN, address, country) is written to app.parties, and its
  // people live in the shared party_contacts / party_contact_phones / party_contact_emails tables.
  const customerParty = await client.query<{ id: string }>(
    `SELECT p.id FROM app.parties p
      JOIN app.party_roles r
        ON r.tenant_id = p.tenant_id AND r.party_id = p.id AND r.role = $3
     WHERE p.tenant_id = $1 AND p.code = $2`,
    [scope.tenantId, DEV_CUSTOMER_PARTY_CODE, 'customer'],
  );
  const customerPartyId = customerParty.rows[0]?.id;
  if (!customerPartyId) {
    throw new Error(`dev seed: customer party ${DEV_CUSTOMER_PARTY_CODE} not found`);
  }
  const customerOwnerId = userIdOf(DEV_CUSTOMER_OWNER_KEY);
  const customer = await client.query(
    `INSERT INTO app.customers (id, tenant_id, relationship, owner_user_id)
     VALUES ($1, $2, 'active', $3::uuid)
     ON CONFLICT (id) DO NOTHING`,
    [customerPartyId, scope.tenantId, customerOwnerId],
  );
  changed += customer.rowCount ?? 0;
  // Only while the profile is new: a PAN or address edited by hand is kept on a re-run. The 9-digit PAN and the
  // address are what the Q-5 tax-invoice and quotation gates read for a domestic customer.
  if ((customer.rowCount ?? 0) > 0) {
    changed += await writePartyIdentity(client, scope, customerPartyId, {
      legalName: ORG_NAMES.customer,
      kind: 'company',
      country: DEV_CUSTOMER_ADDRESS.country,
      panVatNo: DEV_CUSTOMER_PAN,
      industry: null,
      vatRegistered: false,
      addressLine: DEV_CUSTOMER_ADDRESS.line,
      addressCity: DEV_CUSTOMER_ADDRESS.city,
      defaultCurrency: 'NPR',
    });
  }
  const contact = await client.query(
    `INSERT INTO app.party_contacts
       (tenant_id, party_id, full_name, email_norm, country, is_primary, receives_billing)
     SELECT $1::uuid, $2::uuid, $3, $4, $5, true, true
     WHERE NOT EXISTS (
       SELECT 1 FROM app.party_contacts
       WHERE tenant_id = $1::uuid AND party_id = $2::uuid AND is_primary
     )`,
    [
      scope.tenantId,
      customerPartyId,
      DEV_CUSTOMER_CONTACT_NAME,
      DEV_CUSTOMER_CONTACT_EMAIL,
      DEV_CUSTOMER_ADDRESS.country,
    ],
  );
  changed += contact.rowCount ?? 0;
  // The primary email is also the one child row (0981: email_norm mirrors it; party_contact_emails holds all addresses).
  const emails = await client.query(
    `INSERT INTO app.party_contact_emails
       (tenant_id, contact_id, email_norm, label, sort_order, is_primary, created_at)
     SELECT cc.tenant_id, cc.id, cc.email_norm, NULL, 0, true, cc.created_at
     FROM app.party_contacts cc
     WHERE cc.tenant_id = $1::uuid AND cc.party_id = $2::uuid AND cc.is_primary
       AND cc.email_norm IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM app.party_contact_emails e
         WHERE e.tenant_id = cc.tenant_id AND e.contact_id = cc.id
       )`,
    [scope.tenantId, customerPartyId],
  );
  changed += emails.rowCount ?? 0;
  // Its numbers (0981), in one statement and only while the primary contact has none, so a number edited or removed
  // by hand is not added back, and the one-primary-per-contact index is never in play.
  const phones = await client.query(
    `INSERT INTO app.party_contact_phones (tenant_id, contact_id, country, e164, label, sort_order, is_primary)
     SELECT cc.tenant_id, cc.id, v.country, v.e164, v.label, v.sort_order, v.is_primary
     FROM app.party_contacts cc
     CROSS JOIN unnest($3::text[], $4::text[], $5::text[], $6::smallint[], $7::boolean[])
       AS v(country, e164, label, sort_order, is_primary)
     WHERE cc.tenant_id = $1::uuid AND cc.party_id = $2::uuid AND cc.is_primary
       AND NOT EXISTS (
         SELECT 1 FROM app.party_contact_phones ph
         WHERE ph.tenant_id = cc.tenant_id AND ph.contact_id = cc.id
       )`,
    [
      scope.tenantId,
      customerPartyId,
      DEV_CUSTOMER_CONTACT_PHONES.map((p) => p.country),
      DEV_CUSTOMER_CONTACT_PHONES.map((p) => p.e164),
      DEV_CUSTOMER_CONTACT_PHONES.map((p) => p.label),
      DEV_CUSTOMER_CONTACT_PHONES.map((_, i) => i),
      DEV_CUSTOMER_CONTACT_PHONES.map((p) => p.isPrimary),
    ],
  );
  changed += phones.rowCount ?? 0;
  const customerAccount = await client.query(
    `INSERT INTO app.party_accounts (tenant_id, organization_id, party_id, owner_user_id, default_currency, payment_term_id)
     SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, 'NPR', pt.id
     FROM app.payment_terms pt
     WHERE pt.tenant_id = $1::uuid AND pt.code = $5
     ON CONFLICT (tenant_id, organization_id, party_id) DO NOTHING`,
    [scope.tenantId, scope.organizationId, customerPartyId, customerOwnerId, DEV_CUSTOMER_TERM],
  );
  changed += customerAccount.rowCount ?? 0;

  // CUST-DEV is the active dev/QA customer used for portal payment flows, which require an approved KYB case.
  const customerApproverId = userIdOf(VENDOR_APPROVER_KEY);
  const customerKyb = await client.query(
    `INSERT INTO app.verification_cases
       (tenant_id, party_id, party_kind, status, checklist, submitted_by_user_id, submitted_at, reviewer_user_id, decided_at)
     VALUES ($1::uuid, $2::uuid, 'customer', 'approved', '[]'::jsonb, $3::uuid, now(), $4::uuid, now())
     ON CONFLICT (tenant_id, party_id) DO NOTHING`,
    [scope.tenantId, customerPartyId, customerOwnerId, customerApproverId],
  );
  changed += customerKyb.rowCount ?? 0;

  changed += await seedForeignParties(client, scope, userIdOf);
  for (const extra of EXTRA_VENDORS) {
    changed += await seedExtraVendor(
      client,
      scope,
      extra,
      userIdOf(VENDOR_CREATOR_KEY),
      userIdOf(VENDOR_APPROVER_KEY),
    );
  }
  return changed;
}

/**
 * parties_tenant_pan_vat_no_unique (0981: one party per PAN/VAT in a tenant) would refuse a seeded vendor's identity
 * with a bare constraint name: a vendor somebody made by hand that already holds the seeded PAN is named here instead,
 * with what to do about it. Only while the seeded vendor profile is still to be made: a re-run finds it (ON CONFLICT
 * (id) DO NOTHING skips it) even if its PAN was changed since.
 */
async function refuseHeldPan(
  client: pg.ClientBase,
  scope: SeedScope,
  partyId: string,
  pan: string,
  partyCode: string,
): Promise<void> {
  const holder = await client.query<{ id: string; legal_name: string }>(
    `SELECT h.id, h.legal_name
       FROM app.parties h
       JOIN app.vendors v ON v.tenant_id = h.tenant_id AND v.id = h.id
      WHERE h.tenant_id = $1::uuid AND h.pan_vat_no = $2 AND h.id <> $3::uuid
        AND NOT EXISTS (SELECT 1 FROM app.vendors own WHERE own.tenant_id = $1::uuid AND own.id = $3::uuid)`,
    [scope.tenantId, pan, partyId],
  );
  if (holder.rows[0]) {
    throw new Error(
      `dev seed: the PAN ${pan} of ${partyCode} is already held by the vendor "${holder.rows[0].legal_name}" ` +
        `(${holder.rows[0].id}). Change the PAN of that vendor or delete it, then run the seed again.`,
    );
  }
}

/**
 * One of EXTRA_VENDORS: its vendor profile on the party the tenancy step created for its org (found by code and role),
 * its organization identity written to app.parties, a TR account, and, while it is pending_kyc, an editable draft KYB
 * case with the vendor checklist (every item missing), so the portal's KYC document upload has a case to write to. An
 * approved vendor needs no case. The dev vendor has no bank account either, so neither do these.
 */
export async function seedExtraVendor(
  client: pg.ClientBase,
  scope: SeedScope,
  vendor: { partyCode: string; orgName: string; pan: string; status: 'approved' | 'pending_kyc' },
  creatorId: string,
  approverId: string,
): Promise<number> {
  const party = await client.query<{ id: string }>(
    `SELECT p.id FROM app.parties p
      JOIN app.party_roles r
        ON r.tenant_id = p.tenant_id AND r.party_id = p.id AND r.role = $3
     WHERE p.tenant_id = $1 AND p.code = $2`,
    [scope.tenantId, vendor.partyCode, 'vendor'],
  );
  const partyId = party.rows[0]?.id;
  if (!partyId) throw new Error(`dev seed: vendor party ${vendor.partyCode} not found`);
  await refuseHeldPan(client, scope, partyId, vendor.pan, vendor.partyCode);
  let changed = 0;
  const row = await client.query(
    `INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
     VALUES ($1, $2, $3, $4::uuid, CASE WHEN $3 = 'approved' THEN $5::uuid END)
     ON CONFLICT (id) DO NOTHING`,
    [partyId, scope.tenantId, vendor.status, creatorId, approverId],
  );
  changed += row.rowCount ?? 0;
  if ((row.rowCount ?? 0) > 0) {
    changed += await writePartyIdentity(client, scope, partyId, {
      legalName: vendor.orgName,
      kind: 'company',
      country: 'NP',
      panVatNo: vendor.pan,
      industry: null,
      vatRegistered: false,
      addressLine: DEV_VENDOR_ADDRESS.line,
      addressCity: DEV_VENDOR_ADDRESS.city,
      defaultCurrency: 'NPR',
    });
  }
  const account = await client.query(
    `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency, payment_term_id)
     SELECT $1::uuid, $2::uuid, $3::uuid, 'NPR', pt.id
     FROM app.payment_terms pt
     WHERE pt.tenant_id = $1::uuid AND pt.code = $4
     ON CONFLICT (tenant_id, organization_id, vendor_id) DO NOTHING`,
    [scope.tenantId, scope.organizationId, partyId, DEV_VENDOR_TERM],
  );
  changed += account.rowCount ?? 0;
  if (vendor.status === 'pending_kyc') {
    const checklist = VENDOR_CHECKLIST_ITEM_KEYS.map((key) => ({
      key,
      required: (REQUIRED_VENDOR_CHECKLIST_KEYS as readonly string[]).includes(key),
      status: 'missing',
      documentId: null,
      expiresOn: null,
    }));
    const kyb = await client.query(
      `INSERT INTO app.verification_cases (tenant_id, party_id, party_kind, status, checklist)
       VALUES ($1::uuid, $2::uuid, 'vendor', 'draft', $3::jsonb)
       ON CONFLICT (tenant_id, party_id) DO NOTHING`,
      [scope.tenantId, partyId, JSON.stringify(checklist)],
    );
    changed += kyb.rowCount ?? 0;
  }
  return changed;
}

/**
 * Ensures a dev party exists, once per code, with the given role, and returns its id. On 0981 `kind` is the legal form
 * (the default `company` here); identity fields are written by `seedForeignParties` once the role profile is made.
 */
async function seedBareParty(
  client: pg.ClientBase,
  scope: SeedScope,
  role: 'customer' | 'vendor',
  party: { code: string; legalName: string },
): Promise<{ partyId: string; changed: number }> {
  const inserted = await client.query(
    `INSERT INTO app.parties (tenant_id, code, legal_name)
     VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, code) DO NOTHING`,
    [scope.tenantId, party.code, party.legalName],
  );
  const found = await client.query<{ id: string }>(
    `SELECT id FROM app.parties WHERE tenant_id = $1 AND code = $2`,
    [scope.tenantId, party.code],
  );
  const partyId = found.rows[0]?.id;
  if (!partyId) throw new Error(`dev seed: ${role} party ${party.code} not found after insert`);
  const roleRow = await client.query(
    `INSERT INTO app.party_roles (tenant_id, party_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [scope.tenantId, partyId, role],
  );
  return { partyId, changed: (inserted.rowCount ?? 0) + (roleRow.rowCount ?? 0) };
}

/**
 * FX9: a US customer with no PAN and an Indian vendor with an address and a loose tax id, each with a TR account in
 * its own currency, so the country, address and PAN rules can be tried on seeded records. Insert only, like the rest
 * of the dev step: a second run changes 0 rows and a hand edit is kept.
 */
async function seedForeignParties(
  client: pg.ClientBase,
  scope: SeedScope,
  userIdOf: (key: string) => string,
): Promise<number> {
  let changed = 0;
  const c = DEV_FOREIGN_CUSTOMER;
  const customerParty = await seedBareParty(client, scope, 'customer', {
    code: c.code,
    legalName: c.name,
  });
  changed += customerParty.changed;
  const ownerId = userIdOf(DEV_CUSTOMER_OWNER_KEY);
  const customer = await client.query(
    `INSERT INTO app.customers (id, tenant_id, relationship, owner_user_id)
     VALUES ($1, $2, 'active', $3::uuid)
     ON CONFLICT (id) DO NOTHING`,
    [customerParty.partyId, scope.tenantId, ownerId],
  );
  changed += customer.rowCount ?? 0;
  if ((customer.rowCount ?? 0) > 0) {
    // A US party is `foreign` by the parties_foreign_country_check, so kind and country are written together.
    changed += await writePartyIdentity(client, scope, customerParty.partyId, {
      legalName: c.name,
      kind: 'foreign',
      country: c.address.country,
      panVatNo: null,
      industry: null,
      vatRegistered: false,
      addressLine: c.address.line,
      addressCity: c.address.city,
      defaultCurrency: c.currency,
    });
  }
  // A customer is created with a contact (CreateCustomerBodySchema), so this one has its primary contact too.
  const contact = await client.query(
    `INSERT INTO app.party_contacts
       (tenant_id, party_id, full_name, email_norm, country, is_primary, receives_billing)
     SELECT $1::uuid, $2::uuid, $3, $4, $5, true, true
     WHERE NOT EXISTS (
       SELECT 1 FROM app.party_contacts
       WHERE tenant_id = $1::uuid AND party_id = $2::uuid AND is_primary
     )`,
    [scope.tenantId, customerParty.partyId, c.contact.name, c.contact.email, c.address.country],
  );
  changed += contact.rowCount ?? 0;
  const emails = await client.query(
    `INSERT INTO app.party_contact_emails
       (tenant_id, contact_id, email_norm, label, sort_order, is_primary, created_at)
     SELECT cc.tenant_id, cc.id, cc.email_norm, NULL, 0, true, cc.created_at
     FROM app.party_contacts cc
     WHERE cc.tenant_id = $1::uuid AND cc.party_id = $2::uuid AND cc.is_primary
       AND cc.email_norm IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM app.party_contact_emails e
         WHERE e.tenant_id = cc.tenant_id AND e.contact_id = cc.id
       )`,
    [scope.tenantId, customerParty.partyId],
  );
  changed += emails.rowCount ?? 0;
  const customerAccount = await client.query(
    `INSERT INTO app.party_accounts (tenant_id, organization_id, party_id, owner_user_id, default_currency, payment_term_id)
     SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, pt.id
     FROM app.payment_terms pt
     WHERE pt.tenant_id = $1::uuid AND pt.code = $6
     ON CONFLICT (tenant_id, organization_id, party_id) DO NOTHING`,
    [
      scope.tenantId,
      scope.organizationId,
      customerParty.partyId,
      ownerId,
      c.currency,
      DEV_CUSTOMER_TERM,
    ],
  );
  changed += customerAccount.rowCount ?? 0;

  const v = DEV_FOREIGN_VENDOR;
  const vendorParty = await seedBareParty(client, scope, 'vendor', {
    code: v.code,
    legalName: v.name,
  });
  changed += vendorParty.changed;
  await refuseHeldPan(client, scope, vendorParty.partyId, v.pan, v.code);
  const vendor = await client.query(
    `INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
     VALUES ($1, $2, 'approved', $3::uuid, $4::uuid)
     ON CONFLICT (id) DO NOTHING`,
    [
      vendorParty.partyId,
      scope.tenantId,
      userIdOf(VENDOR_CREATOR_KEY),
      userIdOf(VENDOR_APPROVER_KEY),
    ],
  );
  changed += vendor.rowCount ?? 0;
  if ((vendor.rowCount ?? 0) > 0) {
    changed += await writePartyIdentity(client, scope, vendorParty.partyId, {
      legalName: v.name,
      kind: 'foreign',
      country: v.address.country,
      panVatNo: v.pan,
      industry: null,
      vatRegistered: false,
      addressLine: v.address.line,
      addressCity: v.address.city,
      defaultCurrency: v.currency,
    });
  }
  const vendorAccount = await client.query(
    `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency, payment_term_id)
     SELECT $1::uuid, $2::uuid, $3::uuid, $4, pt.id
     FROM app.payment_terms pt
     WHERE pt.tenant_id = $1::uuid AND pt.code = $5
     ON CONFLICT (tenant_id, organization_id, vendor_id) DO NOTHING`,
    [scope.tenantId, scope.organizationId, vendorParty.partyId, v.currency, DEV_VENDOR_TERM],
  );
  changed += vendorAccount.rowCount ?? 0;
  return changed;
}

/**
 * One dev department: created once by name with its head, the head kept equal to the head persona, then each
 * member filed with its department and level. The department row is written and locked before any membership
 * (D55-8): the 0079 membership trigger locks the department after the membership, so taking the department
 * first keeps one lock order with a concurrent Settings save. Each write is guarded by IS DISTINCT FROM, so a
 * re-run changes nothing; the 0079 triggers then find head_user_id and level = 'head' already in step.
 */
async function seedDevDepartment(
  client: pg.ClientBase,
  scope: SeedScope,
  department: DevDepartment,
  userIdOf: (key: string) => string,
): Promise<number> {
  let changed = 0;
  const headId = userIdOf(department.headKey);
  const created = await client.query(
    `INSERT INTO app.departments (tenant_id, organization_id, name, head_user_id)
     SELECT $1::uuid, $2::uuid, $3, $4::uuid
     WHERE NOT EXISTS (
       SELECT 1 FROM app.departments
       WHERE tenant_id = $1::uuid AND organization_id = $2::uuid AND status = 'active'
         AND lower(btrim(name)) = lower(btrim($3))
     )`,
    [scope.tenantId, scope.organizationId, department.name, headId],
  );
  changed += created.rowCount ?? 0;
  const head = await client.query(
    `UPDATE app.departments SET head_user_id = $4::uuid, updated_at = now()
     WHERE tenant_id = $1::uuid AND organization_id = $2::uuid AND status = 'active'
       AND lower(btrim(name)) = lower(btrim($3))
       AND head_user_id IS DISTINCT FROM $4::uuid`,
    [scope.tenantId, scope.organizationId, department.name, headId],
  );
  changed += head.rowCount ?? 0;
  // FOR UPDATE: on a re-run neither write above touched the row, and the lock must still come first.
  const row = await client.query<{ id: string }>(
    `SELECT id FROM app.departments
     WHERE tenant_id = $1 AND organization_id = $2 AND status = 'active'
       AND lower(btrim(name)) = lower(btrim($3))
     FOR UPDATE`,
    [scope.tenantId, scope.organizationId, department.name],
  );
  const departmentId = row.rows[0]?.id;
  if (!departmentId) throw new Error(`dev seed: department "${department.name}" not found`);
  for (const member of department.members) {
    const filed = await client.query(
      `UPDATE app.user_entities SET department_id = $4::uuid, level = $5
       WHERE tenant_id = $1::uuid AND organization_id = $2::uuid AND user_id = $3::uuid
         AND (department_id IS DISTINCT FROM $4::uuid OR level IS DISTINCT FROM $5)`,
      [scope.tenantId, scope.organizationId, userIdOf(member.key), departmentId, member.level],
    );
    changed += filed.rowCount ?? 0;
  }
  return changed;
}

// `app.number_series` is not seeded: this package does not depend on @bos/locale (so no
// fiscalYearOf), and the API's NumberingService creates each row lazily on first use (MEMO, the
// P2 series QT, LD, DEAL and CUS, and the P4 series PR, RFQ, PO, GRN, BILL and PAY).

/**
 * Seeds the kernel rows in ONE transaction and returns how many rows were inserted or changed.
 * A second run changes nothing and returns 0. With `personas` (the dev personas, from index.ts) it also seeds
 * the dev departments and VEND-DEV, which need real user ids; without them that part is skipped. It never writes
 * app.role_permission_levels: until Settings > Access first saves, the engine derives the default level grants in
 * code, and seeded rows there would change that.
 */
export async function seedKernelRows(
  client: pg.ClientBase,
  scope: SeedScope,
  personas?: readonly DevPersona[],
): Promise<number> {
  // Parse first so a bad spec fails before any SQL, and so we store the schema's defaulted form.
  const memoSpec = WorkflowSpecSchema.parse(TEST_MEMO_WORKFLOW_SPEC);
  const memoApproverSpec = WorkflowSpecSchema.parse(MEMO_APPROVER_DEFAULT_SPEC);
  const quotationSpec = WorkflowSpecSchema.parse(QUOTATION_VERSION_WORKFLOW_SPEC);
  const taxInvoiceSpec = WorkflowSpecSchema.parse(TAX_INVOICE_WORKFLOW_SPEC);
  const creditNoteSpec = WorkflowSpecSchema.parse(CREDIT_NOTE_WORKFLOW_SPEC);
  const debitNoteSpec = WorkflowSpecSchema.parse(DEBIT_NOTE_WORKFLOW_SPEC);
  const purchaseRequestSpec = WorkflowSpecSchema.parse(PURCHASE_REQUEST_WORKFLOW_SPEC);
  const prCommitmentSpec = WorkflowSpecSchema.parse(PR_COMMITMENT_WORKFLOW_SPEC);
  const poAmendmentSpec = WorkflowSpecSchema.parse(PO_AMENDMENT_WORKFLOW_SPEC);
  const poVendorChangeSpec = WorkflowSpecSchema.parse(PO_VENDOR_CHANGE_WORKFLOW_SPEC);
  const emergencyReviewSpec = WorkflowSpecSchema.parse(EMERGENCY_REVIEW_WORKFLOW_SPEC);
  const stockAdjustmentSpec = WorkflowSpecSchema.parse(STOCK_ADJUSTMENT_WORKFLOW_SPEC);
  const vendorBillSpec = WorkflowSpecSchema.parse(VENDOR_BILL_WORKFLOW_SPEC);
  const matchExceptionSpec = WorkflowSpecSchema.parse(MATCH_EXCEPTION_WORKFLOW_SPEC);
  const paymentRequestSpec = WorkflowSpecSchema.parse(PAYMENT_REQUEST_WORKFLOW_SPEC);
  const projectBudgetSpec = WorkflowSpecSchema.parse(PROJECT_BUDGET_WORKFLOW_SPEC);
  const changeRequestSpec = WorkflowSpecSchema.parse(CHANGE_REQUEST_WORKFLOW_SPEC);
  const uatWaiverSpec = WorkflowSpecSchema.parse(UAT_WAIVER_WORKFLOW_SPEC);
  const projectCancellationSpec = WorkflowSpecSchema.parse(PROJECT_CANCELLATION_WORKFLOW_SPEC);
  const timesheetEntrySpec = WorkflowSpecSchema.parse(TIMESHEET_ENTRY_WORKFLOW_SPEC_V2);
  const expenseClaimSpec = WorkflowSpecSchema.parse(EXPENSE_CLAIM_WORKFLOW_SPEC);
  const leaveRequestSpec = WorkflowSpecSchema.parse(LEAVE_REQUEST_WORKFLOW_SPEC);
  const attendanceCorrectionSpec = WorkflowSpecSchema.parse(ATTENDANCE_CORRECTION_WORKFLOW_SPEC);
  const payrollPeriodReopenSpec = WorkflowSpecSchema.parse(PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC);
  const travelAdvanceSpec = WorkflowSpecSchema.parse(TRAVEL_ADVANCE_WORKFLOW_SPEC);
  const contractVersionSpec = WorkflowSpecSchema.parse(CONTRACT_VERSION_WORKFLOW_SPEC);
  const glConfigChangeSpec = WorkflowSpecSchema.parse(GL_CONFIG_CHANGE_WORKFLOW_SPEC);
  const glRuleSetSpec = WorkflowSpecSchema.parse(GL_RULE_SET_WORKFLOW_SPEC);
  const glPeriodReopenSpec = WorkflowSpecSchema.parse(GL_PERIOD_REOPEN_WORKFLOW_SPEC);
  const glManualJournalSpec = WorkflowSpecSchema.parse(GL_MANUAL_JOURNAL_WORKFLOW_SPEC);
  const bankReconciliationSpec = WorkflowSpecSchema.parse(BANK_RECONCILIATION_WORKFLOW_SPEC);
  const fxRateCorrectionSpec = WorkflowSpecSchema.parse(FX_RATE_CORRECTION_WORKFLOW_SPEC);
  const fxRevaluationSpec = WorkflowSpecSchema.parse(FX_REVALUATION_WORKFLOW_SPEC);
  const assetDepreciationRunSpec = WorkflowSpecSchema.parse(ASSET_DEPRECIATION_RUN_WORKFLOW_SPEC);
  const assetDisposalSpec = WorkflowSpecSchema.parse(ASSET_DISPOSAL_WORKFLOW_SPEC);
  const employeeSalaryChangeSpec = WorkflowSpecSchema.parse(EMPLOYEE_SALARY_CHANGE_WORKFLOW_SPEC);
  const payrollRunSpec = WorkflowSpecSchema.parse(PAYROLL_RUN_WORKFLOW_SPEC);
  // A missing persona fails here, before BEGIN, like a bad spec.
  if (personas && personas.length > 0) devPeople(personas);
  await client.query('BEGIN');
  try {
    await setSeedActor(client, scope);
    let changed = await seedRolePermissions(client, scope);
    changed += await seedWorkflow(client, scope, {
      key: 'test_memo',
      name: 'Memo approval',
      documentType: 'test_memo',
      spec: memoSpec,
    });
    changed += await seedInrPeg(client, scope);
    changed += await seedWorkflow(client, scope, {
      key: 'quotation_version',
      name: 'Quotation version approval',
      documentType: 'quotation_version',
      spec: quotationSpec,
    });
    // P7 C15: contract approval (Management; Founder above NPR 10,00,000). Migration 0960 holds the same spec.
    changed += await seedWorkflow(client, scope, {
      key: 'contract_version',
      name: 'Contract approval',
      documentType: 'contract_version',
      spec: contractVersionSpec,
    });
    // P4: the PR route ends at the department head (AD10); the commitment route runs on the recommended quote.
    changed += await seedWorkflow(client, scope, {
      key: 'purchase_request',
      name: 'Purchase request approval',
      documentType: 'purchase_request',
      spec: purchaseRequestSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'pr_commitment',
      name: 'Purchase commitment approval',
      documentType: 'pr_commitment',
      spec: prCommitmentSpec,
    });
    // An amendment of an approved PO is re-approved on the amended total, on the commitment's route (AD7).
    changed += await seedWorkflow(client, scope, {
      key: 'po_amendment',
      name: 'Purchase order amendment',
      documentType: 'po_amendment',
      spec: poAmendmentSpec,
    });
    // A draft PO vendor swap whose total differs is re-approved on the commitment's route (K3 Q1).
    changed += await seedWorkflow(client, scope, {
      key: 'po_vendor_change',
      name: 'Purchase order vendor change',
      documentType: 'po_vendor_change',
      spec: poVendorChangeSpec,
    });
    // Management reviews an emergency purchase once it is fully received (F1-Q41).
    changed += await seedWorkflow(client, scope, {
      key: 'emergency_review',
      name: 'Emergency purchase review',
      documentType: 'emergency_review',
      spec: emergencyReviewSpec,
    });
    // Finance approves every stock adjustment; Management too while no limit is set (unit S32).
    changed += await seedWorkflow(client, scope, {
      key: 'stock_adjustment',
      name: 'Stock adjustment',
      documentType: 'stock_adjustment',
      spec: stockAdjustmentSpec,
    });
    // A vendor bill goes Accountant then Finance; a bill outside the match tolerance goes to Finance first (AD5).
    changed += await seedWorkflow(client, scope, {
      key: 'vendor_bill',
      name: 'Vendor bill approval',
      documentType: 'vendor_bill',
      spec: vendorBillSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'match_exception',
      name: 'Match exception approval',
      documentType: 'match_exception',
      spec: matchExceptionSpec,
    });
    // A payment request goes to Finance, plus the AD4 bands unless every bill was matched against its PO (AD5, AD8).
    changed += await seedWorkflow(client, scope, {
      key: 'payment_request',
      name: 'Payment request approval',
      documentType: 'payment_request',
      spec: paymentRequestSpec,
    });
    for (const [code, name] of [
      ['GENERAL', 'General'],
      ['OPERATIONS', 'Operations'],
      ['ADMIN', 'Administration'],
    ]) {
      const result = await client.query(
        `INSERT INTO app.cost_centers (tenant_id, organization_id, code, name)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, organization_id, code) DO NOTHING`,
        [scope.tenantId, scope.organizationId, code, name],
      );
      changed += result.rowCount ?? 0;
    }
    // The bank and expense account pickers (payment requests, bill lines) need rows to pick from in dev. These rows
    // are fictional, so they come only with the dev personas: production (bootstrap-prod passes none) starts with
    // empty lists, and the entity adds its real accounts through the company-accounts admin.
    if (personas && personas.length > 0) {
      changed += await seedCompanyAccounts(client, scope);
    }
    changed += await seedTaxCodes(client, scope);
    changed += await seedSalesReferences(client, scope);
    changed += await seedPaymentTerms(client, scope);
    changed += await seedWithholdingCodes(client, scope);
    // P3 sales and invoicing: an Accountant to Finance route per money document (plan A5); a tax invoice from an
    // approved billing schedule goes to Finance only (F1-Q30).
    changed += await seedWorkflow(client, scope, {
      key: 'tax_invoice',
      name: 'Tax invoice approval',
      documentType: 'tax_invoice',
      spec: taxInvoiceSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'credit_note',
      name: 'Credit note approval',
      documentType: 'credit_note',
      spec: creditNoteSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'debit_note',
      name: 'Debit note approval',
      documentType: 'debit_note',
      spec: debitNoteSpec,
    });
    // Who signs "Approved by" on a memo (F1-Q9): the requester's department head, else the Founder. Migration 0127
    // adds the same v1 to entities that existed before it.
    changed += await seedWorkflow(client, scope, {
      key: MEMO_APPROVER_DOCUMENT_TYPE,
      name: 'Memo approver',
      documentType: MEMO_APPROVER_DOCUMENT_TYPE,
      spec: memoApproverSpec,
    });
    // P5 (D-P5-08, D-P5-09, D-P5-12): Management on budgets and UAT waivers, Finance on change requests, with the
    // Founder above NPR 1,000,000 unless the Founder raised it (AD8). Migration 0224 adds the same v1 to entities
    // that existed before it. D-P5-11: timesheet entries go to the line manager, then the Project Manager
    // (migration 0227 adds that v1 to entities that existed before it).
    changed += await seedWorkflow(client, scope, {
      key: 'project_budget',
      name: 'Project budget',
      documentType: 'project_budget',
      spec: projectBudgetSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'change_request',
      name: 'Change request',
      documentType: 'change_request',
      spec: changeRequestSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'uat_waiver',
      name: 'Acceptance testing waiver',
      documentType: 'uat_waiver',
      spec: uatWaiverSpec,
    });
    // P5-U3: Management approves every project cancellation. Migration 0226 adds the same v1 to entities that
    // existed before it.
    changed += await seedWorkflow(client, scope, {
      key: 'project_cancellation',
      name: 'Project cancellation',
      documentType: 'project_cancellation',
      spec: projectCancellationSpec,
    });
    // P5-U5, P7 H08: line manager from the reporting line, then Project Manager. Migration 0227 added v1 to entities that existed before it, and 0415 moved those still on v1 to this route.
    changed += await seedWorkflow(client, scope, {
      key: 'timesheet_entry',
      name: 'Timesheet entry',
      documentType: 'timesheet_entry',
      spec: timesheetEntrySpec,
    });
    // P7 H15: line manager, Accountant, Finance, then Management / Founder by band. Migration 0441 adds the same v1
    // to entities that existed before it.
    changed += await seedWorkflow(client, scope, {
      key: 'expense_claim',
      name: 'Expense claim',
      documentType: 'expense_claim',
      spec: expenseClaimSpec,
    });
    // P7 H12: line manager, then HR. Migration 0436 adds the same v1 to entities that existed before it.
    changed += await seedWorkflow(client, scope, {
      key: 'leave_request',
      name: 'Leave request',
      documentType: 'leave_request',
      spec: leaveRequestSpec,
    });
    // P7 H22: line manager, then HR (Management too for a locked period). Migration 0466 adds the same v1 to older entities.
    changed += await seedWorkflow(client, scope, {
      key: 'attendance_correction',
      name: 'Attendance correction',
      documentType: 'attendance_correction',
      spec: attendanceCorrectionSpec,
    });
    // P7 H22: Finance, then Management, two different people.
    changed += await seedWorkflow(client, scope, {
      key: 'payroll_period_reopen',
      name: 'Payroll period reopening',
      documentType: 'payroll_period_reopen',
      spec: payrollPeriodReopenSpec,
    });
    // P7 H16: line manager, Accountant, Finance; Management and Founder above the bands. Migration 0451 adds the
    // same v1 to entities that existed before it.
    changed += await seedWorkflow(client, scope, {
      key: 'travel_advance',
      name: 'Travel advance',
      documentType: 'travel_advance',
      spec: travelAdvanceSpec,
    });
    // P7 Finance (F00): the eleven Finance workflows. Each owning unit's publish migration adds
    // the same v1 to entities that existed before.
    changed += await seedWorkflow(client, scope, {
      key: 'gl_config_change',
      name: 'Chart of accounts change',
      documentType: 'gl_config_change',
      spec: glConfigChangeSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'gl_rule_set',
      name: 'Posting rules approval',
      documentType: 'gl_rule_set',
      spec: glRuleSetSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'gl_period_reopen',
      name: 'Period reopen',
      documentType: 'gl_period_reopen',
      spec: glPeriodReopenSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'gl_manual_journal',
      name: 'Manual journal approval',
      documentType: 'gl_manual_journal',
      spec: glManualJournalSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'bank_reconciliation',
      name: 'Bank reconciliation approval',
      documentType: 'bank_reconciliation',
      spec: bankReconciliationSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'fx_rate_correction',
      name: 'Exchange rate correction',
      documentType: 'fx_rate_correction',
      spec: fxRateCorrectionSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'fx_revaluation',
      name: 'Currency revaluation',
      documentType: 'fx_revaluation',
      spec: fxRevaluationSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'asset_depreciation_run',
      name: 'Depreciation run',
      documentType: 'asset_depreciation_run',
      spec: assetDepreciationRunSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'asset_disposal',
      name: 'Asset disposal',
      documentType: 'asset_disposal',
      spec: assetDisposalSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'employee_salary_change',
      name: 'Salary change',
      documentType: 'employee_salary_change',
      spec: employeeSalaryChangeSpec,
    });
    changed += await seedWorkflow(client, scope, {
      key: 'payroll_run',
      name: 'Payroll run',
      documentType: 'payroll_run',
      spec: payrollRunSpec,
    });
    // After the payment terms (the vendor account points at NET30).
    if (personas && personas.length > 0) {
      changed += await seedDevPeopleAndVendor(client, scope, personas);
    }
    await client.query('COMMIT');
    return changed;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
