// Demo rows of the People lane (P7). H10 adds the employee records of three demo people and a functional manager
// line (recorded by the demo HR head), so "My work" and "My record" have data on a test stack. Each later People
// unit adds the demo rows of its own tables. Never imported by the production bootstrap.
import { withDemoTx, type DemoSeedContext } from './context.js';

/** Persona key, employee number, legal name (the punny demo names of X-U08). */
const DEMO_EMPLOYEES = [
  ['employee', 'D-001', 'Anita Break'],
  ['employee2', 'D-002', 'Tim Sheet'],
  ['linemanager', 'D-003', 'Manny Jer'],
] as const;

/** The two people who report to `linemanager`. */
const DEMO_REPORTS = ['employee', 'employee2'] as const;

function userOf(ctx: DemoSeedContext, key: string): string {
  const userId = ctx.users.get(key);
  if (userId === undefined)
    throw new Error(`demo seed needs persona "${key}" in app.users; run the dev seed first`);
  return userId;
}

/** Idempotent: both statements skip rows that already exist, so a second run writes nothing. */
export async function seedDemoPeople(ctx: DemoSeedContext): Promise<void> {
  const people = DEMO_EMPLOYEES.map(([key, employeeNo, legalName]) => ({
    employeeNo,
    legalName,
    userId: userOf(ctx, key),
  }));
  // The demo HR head records the manager lines. Not the founder: the dev seed gives the founder no app.users row
  // (the API creates it at first sign-in), so on a fresh stack it is not there yet.
  const recordedBy = userOf(ctx, 'hrhead');
  const manager = userOf(ctx, 'linemanager');
  const reports = DEMO_REPORTS.map((key) => userOf(ctx, key));

  await withDemoTx(ctx, async (client) => {
    for (const person of people) {
      await client.query(
        `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, user_id, status,
           employment_type, join_date, record_complete)
         VALUES ($1, $2, $3, $4, $5, 'active', 'permanent', '2025-07-17', true)
         ON CONFLICT DO NOTHING`,
        [ctx.tenantId, ctx.organizationId, person.employeeNo, person.legalName, person.userId],
      );
    }
    // Found by login, so a row that already existed under another number gets its manager line too.
    for (const report of reports) {
      await client.query(
        `INSERT INTO app.employee_manager_assignments (tenant_id, organization_id, employee_id,
           manager_employee_id, kind, effective_from, created_by)
         SELECT $1, $2, e.id, m.id, 'functional', '2025-07-17', $3
         FROM app.employees e
         JOIN app.employees m ON m.tenant_id = e.tenant_id AND m.organization_id = e.organization_id
           AND m.user_id = $5 AND m.status <> 'exited'
         WHERE e.tenant_id = $1 AND e.organization_id = $2 AND e.user_id = $4 AND e.status <> 'exited'
           AND NOT EXISTS (SELECT 1 FROM app.employee_manager_assignments a
             WHERE a.tenant_id = $1 AND a.organization_id = $2 AND a.employee_id = e.id AND a.kind = 'functional')`,
        [ctx.tenantId, ctx.organizationId, recordedBy, report, manager],
      );
    }
  });
}
