// Demo rows of the Platform lane (P7, X-U08): the proposed People grid and the payroll demo grants, and the
// Nuts and Bolts Suppliers vendor row.
import { PEOPLE_PROPOSED_GRANTS, type Permission, type RoleKey } from '@bos/contracts';

import { seedExtraVendor } from '../db-seed.js';
import { withDemoTx, type DemoSeedContext } from './context.js';
import { DEMO_VENDOR_PAN } from './personas.js';

/** Card A-11 option (a) for payroll, on demo stacks only. Production: Kuu names the holders. */
export const DEMO_PAYROLL_GRANTS: Partial<Record<RoleKey, Partial<Record<Permission, 'all'>>>> = {
  finance: {
    'payroll.config.write': 'all',
    'payroll.salary.read': 'all',
    'payroll.salary.write': 'all',
    'payroll.run.read': 'all',
    'payroll.run.prepare': 'all',
    'payroll.payslip.read': 'all',
    'payroll.report.read': 'all',
    'payroll.payout.read': 'all',
  },
  hr: {
    'payroll.salary.read': 'all',
    'payroll.run.read': 'all',
    'payroll.payslip.publish': 'all',
    'payroll.payslip.read': 'all',
    'payroll.report.read': 'all',
  },
  accountant: {
    'payroll.run.read': 'all',
    'payroll.report.read': 'all',
  },
};

export async function seedDemoApiClient(
  _ctx: DemoSeedContext,
  _zitadelUserId: string,
): Promise<number> {
  throw new Error('not implemented');
}

export async function seedDemoPlatform(ctx: DemoSeedContext): Promise<void> {
  const userIdOf = (key: string): string => {
    const id = ctx.users.get(key);
    if (!id)
      throw new Error(`demo seed needs persona "${key}" in app.users; run the dev seed first`);
    return id;
  };
  const creatorId = userIdOf('procurement');
  const approverId = userIdOf('management');
  await withDemoTx(ctx, async (client) => {
    let changed = 0;
    for (const grid of [PEOPLE_PROPOSED_GRANTS, DEMO_PAYROLL_GRANTS]) {
      for (const [roleKey, grants] of Object.entries(grid)) {
        for (const permission of Object.keys(grants)) {
          // seeded = false, as for a grant a Founder made: the kernel seed neither changes nor deletes the row.
          const result = await client.query(
            `INSERT INTO app.role_permissions (tenant_id, role_key, permission, scope, seeded)
             VALUES ($1, $2, $3, 'all', false)
             ON CONFLICT (tenant_id, role_key, permission) DO UPDATE
               SET scope = 'all', seeded = false
               WHERE role_permissions.scope IS DISTINCT FROM 'all' OR role_permissions.seeded
             RETURNING id`,
            [ctx.tenantId, roleKey, permission],
          );
          changed += result.rowCount ?? 0;
        }
      }
    }
    // The API caches grants per authz version (as bumpAuthzVersion in ../db-seed.ts, which is not exported).
    if (changed > 0) {
      await client.query(
        `INSERT INTO app.authz_versions (tenant_id, version)
         VALUES ($1, 1)
         ON CONFLICT (tenant_id) DO UPDATE
           SET version = authz_versions.version + 1`,
        [ctx.tenantId],
      );
    }
    await seedExtraVendor(
      client,
      {
        tenantId: ctx.tenantId,
        organizationId: ctx.organizationId,
        correlationId: ctx.correlationId,
      },
      { partyCode: 'VEND-NUTS', pan: DEMO_VENDOR_PAN, status: 'approved' },
      creatorId,
      approverId,
    );
  });
}
