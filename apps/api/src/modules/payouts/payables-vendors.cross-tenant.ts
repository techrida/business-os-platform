// Record builder of the cross-tenant suite for the vendor statement route (unit F12): one vendor of tenant A with an
// approved account in A, addressed as { id }. Every value a unique key covers (PAN) is drawn per build, so the suite
// can build it as often as it likes.
import { randomInt, randomUUID } from 'node:crypto';

import { createParty, createStaffUser } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from '../../testing/cross-tenant/builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/payables/vendors'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { partyId: vendorId } = await createParty(ctx.ownerPool, {
        tenantId: scope.tenantId,
        kind: 'vendor',
        organizationId: scope.organizationId,
      });
      const { userId: maker } = await createStaffUser(ctx.ownerPool, {
        ...scope,
        idpOrgId: ctx.tenantA.idpOrgId,
      });
      const { userId: checker } = await createStaffUser(ctx.ownerPool, {
        ...scope,
        idpOrgId: ctx.tenantA.idpOrgId,
      });
      await inBuilderTx(ctx, scope, async (client) => {
        await client.query(
          `INSERT INTO app.vendors (id, tenant_id, legal_name, pan, status, created_by, approved_by)
           VALUES ($1, $2, $3, $4, 'approved', $5, $6)`,
          [
            vendorId,
            scope.tenantId,
            `Cross Tenant Vendor ${randomUUID().slice(0, 8)}`,
            String(randomInt(100_000_000, 999_999_999)),
            maker,
            checker,
          ],
        );
        await client.query(
          `INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
           VALUES ($1, $2, $3, true)`,
          [scope.tenantId, scope.organizationId, vendorId],
        );
      });
      return { id: vendorId };
    },
  },
];
