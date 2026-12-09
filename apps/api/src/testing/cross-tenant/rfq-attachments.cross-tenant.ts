// Record builder of the cross-tenant suite for the files shared on an RFQ (unit S03): an open RFQ of tenant A with
// one shared file, so DELETE /v1/procurement/rfqs/:id/attachments/:attachmentId addresses a real row.
import { randomUUID } from 'node:crypto';

import { createCostCenter, createDepartment, createStaffUser } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/procurement/rfqs/:id/attachments'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { departmentId } = await createDepartment(ctx.ownerPool, scope);
      const { costCenterId } = await createCostCenter(ctx.ownerPool, scope);
      const { userId } = await createStaffUser(ctx.ownerPool, {
        ...scope,
        idpOrgId: ctx.tenantA.idpOrgId,
        departmentId,
      });
      return inBuilderTx(ctx, scope, async (client) => {
        const pr = await client.query<{ id: string }>(
          `INSERT INTO app.purchase_requests
             (tenant_id, organization_id, request_type, department_id, requester_user_id, cost_center_id,
              justification, required_by, budget_code)
           VALUES ($1, $2, 'goods', $3, $4, $5, 'Cross tenant probe', '2027-01-31', 'CT-1')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, departmentId, userId, costCenterId],
        );
        // The suite builds more than once in the same organisation: every build gets its own RFQ number.
        const rfq = await client.query<{ id: string }>(
          `INSERT INTO app.rfqs (tenant_id, organization_id, purchase_request_id, number, deadline, created_by)
           VALUES ($1, $2, $3, $4, now() + interval '7 days', $5) RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            pr.rows[0]!.id,
            `RFQ-XT-${randomUUID().slice(0, 8)}`,
            userId,
          ],
        );
        const id = rfq.rows[0]!.id;
        const doc = await client.query<{ id: string }>(
          `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
           VALUES ($1, $2, 'rfq', $3) RETURNING id`,
          [scope.tenantId, scope.organizationId, id],
        );
        const attachment = await client.query<{ id: string }>(
          `INSERT INTO app.rfq_attachments (tenant_id, organization_id, rfq_id, document_id, added_by)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [scope.tenantId, scope.organizationId, id, doc.rows[0]!.id, userId],
        );
        return { id, attachmentId: attachment.rows[0]!.id };
      });
    },
  },
];
