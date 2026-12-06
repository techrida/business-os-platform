// Record builder of the cross-tenant suite for the departments admin routes.
import { createDepartment } from '@bos/db';

import type { CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/admin/departments'],
    build: async (ctx) => {
      const { departmentId } = await createDepartment(ctx.ownerPool, {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      });
      return { id: departmentId };
    },
    bodies: {
      'PATCH /v1/admin/departments/:id': { name: 'Cross tenant probe', expectedVersion: 1 },
      'POST /v1/admin/departments/:id/retire': { expectedVersion: 1 },
      'POST /v1/admin/departments/:id/restore': { expectedVersion: 1 },
    },
  },
];
