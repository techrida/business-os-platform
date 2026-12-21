import {
  DEFAULT_ROLE_PERMISSIONS,
  type RoleKey,
  type Permission,
  type AccessScope,
} from '@bos/contracts';
import { createTenantWithEntity, createStaffUser, createParty } from '@bos/db';
import { sql } from 'drizzle-orm';
import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx } from '../../../platform/db/tx';
import { AuditService } from '../../../platform/audit/audit.service';
import { ReportsModule } from '../reports.module';
import { ReportsService } from '../reports.service';

/** Real app-role reads; only the request context is substituted. Each world owns a fresh tenant. */
export async function reportsFixture(db: Db, pool: Parameters<typeof createTenantWithEntity>[0]) {
  const tenant = await createTenantWithEntity(pool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const user = (await createStaffUser(pool, tenant)).userId;
  const other = (await createStaffUser(pool, tenant)).userId;
  const { partyId: customer } = await createParty(pool, {
    tenantId: tenant.tenantId,
    kind: 'customer',
  });
  const principal: Principal & { grants: Map<Permission, AccessScope> } = {
    ...scope,
    userId: user,
    zitadelUserId: `z-${user}`,
    idpOrgId: tenant.idpOrgId,
    orgKind: 'staff',
    partyId: null,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map(),
  };
  const caller = { current: () => ({ scope, principal, actor: systemActor('reports-test') }) };
  const service = new ReportsService(db, caller, new AuditService(db));
  new ReportsModule(service).onModuleInit();
  const as = (role: RoleKey) => {
    principal.grants = new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<
      Permission,
      AccessScope
    >;
  };
  as('founder');
  const seed = (statement: ReturnType<typeof sql>) => {
    const write = async (tx: DbTransaction) => await tx.execute(statement);
    return withTx(db, scope, systemActor('reports-test'), write);
  };
  await seed(
    sql`UPDATE app.parties SET legal_name = 'Reports customer', address_line = 'Marg', address_city = 'Kathmandu' WHERE id = ${customer} AND tenant_id = ${scope.tenantId}`,
  );
  await seed(
    sql`INSERT INTO app.customers (id, tenant_id) VALUES (${customer}, ${scope.tenantId})`,
  );
  return { scope, user, other, customer, principal, service, as, seed };
}
