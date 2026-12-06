// The tenant rule, as a check that can fail:
//   every table in schema "app" or "audit" with a tenant_id column (and app.tenants, keyed on id) has row-level
//   security on and exactly one policy, tenant_isolation, for all commands and all roles, whose USING and WITH CHECK
//   are both `<column> = app.current_tenant_id()`. A new table's migration ends with
//   `SELECT app.enable_tenant_rls('app.<table>');` (migration 0300), and this check turns the build red without it.
//
// RLS_PENDING lists the tables that existed before the rule and have no policy yet. A pending table that already has
// a policy also fails, so the list can only shrink.
//
// Run it with the role's default search_path: with "app" on the path PostgreSQL prints the function without its
// schema, and every table then reads as wrong_policy.
//
//   node packages/db/dist/check-rls.js        (reads DATABASE_MIGRATE_URL; exit code 1 = violations)
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { z } from 'zod';

import type { Queryable } from './check-tenancy.js';
import { createDb } from './client.js';

export const RLS_POLICY_NAME = 'tenant_isolation';

/** Existing tables ("schema.table") that have no policy yet. Only X-T06, X-T07 and X-T08 edit it, and only to remove names. */
export const RLS_PENDING: readonly string[] = [
  // 0312 (X-T06): 40 names
  'app.tenants',
  'app.organizations',
  'app.parties',
  'app.idp_orgs',
  'app.departments',
  'app.users',
  'app.user_roles',
  'app.role_permissions',
  'app.role_permission_levels',
  'app.authz_versions',
  'app.user_entities',
  'app.access_revisions',
  'app.access_assignment_rules',
  'app.access_assignment_handovers',
  'app.settings',
  'app.number_series',
  'app.fx_rates',
  'app.workflow_definitions',
  'app.workflow_versions',
  'app.approval_groups',
  'app.approval_group_members',
  'app.delegations',
  'app.approval_requests',
  'app.approval_steps',
  'app.approval_actions',
  'app.documents',
  'app.document_versions',
  'app.document_render_failures',
  'app.logo_image_stats',
  'app.idempotency_keys',
  'app.notifications',
  'app.outbox',
  'app.test_memos',
  'app.cost_centers',
  'app.party_import_batches',
  'app.company_bank_accounts',
  'app.expense_accounts',
  'app.verification_review_events',
  'audit.audit_events',
  'audit.chain_seals',
  // 0314 (X-T07): 46 names
  'app.customers',
  'app.customer_contacts',
  'app.customer_contact_phones',
  'app.verification_cases',
  'app.party_accounts',
  'app.lead_lost_reasons',
  'app.leads',
  'app.lead_phones',
  'app.opportunities',
  'app.requirements',
  'app.proposals',
  'app.activities',
  'app.opportunity_stage_history',
  'app.tax_codes',
  'app.payment_terms',
  'app.quotations',
  'app.quotation_versions',
  'app.quotation_lines',
  'app.quotation_tax_summary',
  'app.quotation_version_editors',
  'app.quotation_acceptances',
  'app.quotation_evidence_confirmations',
  'app.quotation_status_history',
  'app.sales_units',
  'app.hs_codes',
  'app.sales_line_titles',
  'app.sales_line_defaults',
  'app.sales_line_suggestions',
  'app.sales_orders',
  'app.sales_order_lines',
  'app.sales_order_tax_summary',
  'app.sales_order_evidence',
  'app.sales_order_delivery_releases',
  'app.billing_schedule_lines',
  'app.invoices',
  'app.invoice_lines',
  'app.invoice_tax_summary',
  'app.invoice_print_log',
  'app.invoice_pending_prints',
  'app.payments',
  'app.payment_proofs',
  'app.payment_promises',
  'app.withholding_codes',
  'app.open_items',
  'app.open_item_allocations',
  'app.posting_events',
  // 0315 (X-T08): 55 names
  'app.vendors',
  'app.vendor_contacts',
  'app.vendor_contact_phones',
  'app.vendor_bank_accounts',
  'app.vendor_accounts',
  'app.purchase_requests',
  'app.purchase_request_lines',
  'app.rfqs',
  'app.rfq_vendors',
  'app.vendor_quotations',
  'app.vendor_quotation_lines',
  'app.vendor_quotation_submissions',
  'app.vendor_comparison_scores',
  'app.purchase_orders',
  'app.purchase_order_versions',
  'app.purchase_order_lines',
  'app.receipts',
  'app.receipt_lines',
  'app.receipt_serials',
  'app.vendor_bills',
  'app.vendor_bill_submissions',
  'app.vendor_bill_lines',
  'app.match_results',
  'app.match_exceptions',
  'app.payment_requests',
  'app.payment_request_lines',
  'app.project_settings',
  'app.projects',
  'app.project_handovers',
  'app.project_team_members',
  'app.project_closure_checklists',
  'app.project_budgets',
  'app.project_budget_lines',
  'app.project_milestones',
  'app.project_deliverables',
  'app.employee_cost_rates',
  'app.timesheet_entries',
  'app.project_change_requests',
  'app.uat_sessions',
  'app.uat_test_cases',
  'app.uat_waivers',
  'app.uat_observations',
  'app.uat_waiver_observations',
  'app.project_portal_comments',
  'app.project_shared_documents',
  'app.pm_states',
  'app.pm_labels',
  'app.pm_cycles',
  'app.pm_work_items',
  'app.pm_work_item_assignees',
  'app.pm_work_item_labels',
  'app.pm_work_item_relations',
  'app.pm_cycle_work_items',
  'app.pm_work_item_comments',
  'app.pm_saved_views',
];

export interface RlsOptions {
  /** Defaults to RLS_PENDING. */
  pending?: readonly string[];
  /** Defaults to ['app', 'audit']. */
  schemas?: readonly string[];
}

export interface RlsViolation {
  /** "schema.table" */
  table: string;
  rule: 'missing_policy' | 'wrong_policy' | 'pending_has_policy' | 'forced';
  detail: string;
}

const PolicySchema = z.object({
  name: z.string(),
  cmd: z.string(),
  permissive: z.boolean(),
  roles: z.string(),
  using: z.string().nullable(),
  check: z.string().nullable(),
});

const RowSchema = z.object({
  schema_name: z.string(),
  table_name: z.string(),
  has_tenant_id: z.boolean(),
  rls_enabled: z.boolean(),
  rls_forced: z.boolean(),
  policies: z.array(PolicySchema),
});

type Policy = z.infer<typeof PolicySchema>;

// pg_catalog rather than information_schema, for the same reason as check-tenancy and check-audit: information_schema
// only lists tables the connected role may access. relkind r = ordinary table, p = partitioned table. polcmd '*' is
// all commands, polroles '{0}' is all roles (PUBLIC).
const SQL = `
  SELECT n.nspname AS schema_name,
         c.relname AS table_name,
         EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND a.attnum > 0 AND NOT a.attisdropped)
           AS has_tenant_id,
         c.relrowsecurity AS rls_enabled,
         c.relforcerowsecurity AS rls_forced,
         coalesce((SELECT json_agg(json_build_object(
                            'name', p.polname,
                            'cmd', p.polcmd::text,
                            'permissive', p.polpermissive,
                            'roles', p.polroles::text,
                            'using', pg_get_expr(p.polqual, p.polrelid),
                            'check', pg_get_expr(p.polwithcheck, p.polrelid)) ORDER BY p.polname)
                     FROM pg_policy p WHERE p.polrelid = c.oid), '[]'::json) AS policies
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = ANY($1::text[])
     AND c.relkind IN ('r', 'p')
   ORDER BY 1, 2`;

// Whitespace outside double quotes only: quotes, case and the spaces inside a quoted identifier tell distinct columns
// apart ("Tenant_ID" and "tenant _id" are not tenant_id). A doubled quote inside an identifier toggles twice.
const normalise = (text: string | null): string | null => {
  if (text === null) return null;
  let quoted = false;
  let out = '';
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    if (quoted || !/\s/.test(char)) out += char;
  }
  return out;
};

/** The standard expression as PostgreSQL prints it, plain or with quote_all_identifiers on. Nothing else passes. */
const expectedTexts = (column: string): ReadonlySet<string> =>
  new Set([`(${column}=app.current_tenant_id())`, `("${column}"="app"."current_tenant_id"())`]);

/** The name of the first check the one policy fails and the value found, or null when it is the standard policy. */
function policyProblem(policy: Policy, column: string): string | null {
  const expected = expectedTexts(column);
  const matches = (text: string | null): boolean => {
    const normalised = normalise(text);
    return normalised !== null && expected.has(normalised);
  };
  const checks: [string, boolean, unknown][] = [
    ['name', policy.name === RLS_POLICY_NAME, policy.name],
    ['command', policy.cmd === '*', policy.cmd],
    ['permissive', policy.permissive, policy.permissive],
    ['roles', policy.roles === '{0}', policy.roles],
    ['using', matches(policy.using), policy.using],
    ['check', matches(policy.check), policy.check],
  ];
  const failed = checks.find(([, passes]) => !passes);
  return failed === undefined ? null : `${failed[0]}: ${String(failed[2])}`;
}

/** Returns every table that breaks the tenant rule, and why (empty means the rule holds). */
export async function checkRls(db: Queryable, options: RlsOptions = {}): Promise<RlsViolation[]> {
  const schemas = options.schemas ?? ['app', 'audit'];
  const pending = new Set(options.pending ?? RLS_PENDING);
  const { rows } = await db.query(SQL, [[...schemas]]);

  const violations: RlsViolation[] = [];
  for (const row of z.array(RowSchema).parse(rows)) {
    const table = `${row.schema_name}.${row.table_name}`;
    if (row.rls_forced) {
      violations.push({ table, rule: 'forced', detail: 'FORCE ROW LEVEL SECURITY is set' });
    }
    if (!row.has_tenant_id && table !== 'app.tenants') continue;
    if (pending.has(table)) {
      if (row.rls_enabled || row.policies.length > 0) {
        violations.push({
          table,
          rule: 'pending_has_policy',
          detail: 'remove it from RLS_PENDING',
        });
      }
      continue;
    }
    const [policy, ...others] = row.policies;
    if (!row.rls_enabled) {
      violations.push({
        table,
        rule: 'missing_policy',
        detail: 'row-level security is not enabled',
      });
    } else if (policy === undefined) {
      violations.push({ table, rule: 'missing_policy', detail: 'no policy' });
    } else if (others.length > 0) {
      const names = row.policies.map((p) => p.name).join(', ');
      violations.push({
        table,
        rule: 'wrong_policy',
        detail: `expected one policy, found: ${names}`,
      });
    } else {
      const problem = policyProblem(policy, table === 'app.tenants' ? 'id' : 'tenant_id');
      if (problem !== null) violations.push({ table, rule: 'wrong_policy', detail: problem });
    }
  }
  return violations;
}

/** One line for logs and errors: `<table>: <rule> (<detail>)`, joined by `; `. */
export function describeRlsViolations(violations: readonly RlsViolation[]): string {
  return violations.map((v) => `${v.table}: ${v.rule} (${v.detail})`).join('; ');
}

/** Like checkRls, but throws an Error that names every violation. */
export async function assertRls(db: Queryable, options: RlsOptions = {}): Promise<void> {
  const violations = await checkRls(db, options);
  if (violations.length > 0) {
    throw new Error(`rls check failed: ${describeRlsViolations(violations)}`);
  }
}

async function main(): Promise<void> {
  const env = z.object({ DATABASE_MIGRATE_URL: z.string().min(1) }).safeParse(process.env);
  if (!env.success) {
    console.error('check-rls: DATABASE_MIGRATE_URL is not set');
    process.exitCode = 1;
    return;
  }
  const { pool, close } = createDb(env.data.DATABASE_MIGRATE_URL, { max: 1 });
  try {
    const violations = await checkRls(pool);
    if (violations.length > 0) {
      // Table names and fixed reasons only: nothing from a row or a connection string can leak into CI logs.
      console.error(`check-rls: FAIL ${describeRlsViolations(violations)}`);
      process.exitCode = 1;
    } else {
      console.log('check-rls: ok');
    }
  } catch (error) {
    // Message only: a pg error can echo connection details.
    console.error(
      `check-rls: could not run (${error instanceof Error ? error.message : 'unknown error'})`,
    );
    process.exitCode = 1;
  } finally {
    await close();
  }
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  void main();
}
