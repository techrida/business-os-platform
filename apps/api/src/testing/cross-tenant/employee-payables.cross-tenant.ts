// Cross-tenant proof-content route fixture for employee payout proofs (unit F16).
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/employee-payables/proof-files/:docId/versions'],
    controlRoute: 'PUT /v1/employee-payables/proof-files/:docId/versions/:verId/content',
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      return inBuilderTx(ctx, scope, async (client) => {
        const employee = await client.query<{ id: string }>(
          `INSERT INTO app.employees
             (tenant_id, organization_id, employee_no, legal_name, employment_type, created_by)
           VALUES ($1, $2, $3, 'Cross Tenant Employee', 'permanent', $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `XT-${randomUUID().slice(0, 8)}`, ctx.userA],
        );
        const employeeId = employee.rows[0]!.id;
        await client.query(
          `INSERT INTO app.expense_payment_handoffs
             (tenant_id, organization_id, kind, source_type, source_id, employee_id, direction, amount_npr)
           VALUES ($1, $2, 'expense_reimbursement', 'expense_claim', $3, $4, 'pay_employee', 100.00)`,
          [scope.tenantId, scope.organizationId, randomUUID(), employeeId],
        );
        const documentId = randomUUID();
        const versionId = randomUUID();
        await client.query(
          `INSERT INTO app.documents
             (id, tenant_id, organization_id, owner_type, owner_id, created_by)
           VALUES ($1, $2, $3, 'employee_payout', $4, $5)`,
          [documentId, scope.tenantId, scope.organizationId, employeeId, ctx.userA],
        );
        await client.query(
          `INSERT INTO app.document_versions
             (id, tenant_id, organization_id, document_id, version, filename, declared_mime,
              size_bytes, storage_key, status, uploaded_by)
           VALUES ($1, $2, $3, $4, 1, 'employee-proof.pdf', 'application/pdf', 38, $5,
                   'awaiting_content', $6)`,
          [
            versionId,
            scope.tenantId,
            scope.organizationId,
            documentId,
            `${scope.tenantId}/${versionId}`,
            ctx.userA,
          ],
        );
        return { docId: documentId, verId: versionId };
      });
    },
  },
];
