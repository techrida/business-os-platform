// Record builder of the cross-tenant suite for one employee's documents (P7 unit H07): an employee of tenant A
// with one active document type, a kernel document and its first version, and the employee_documents row that
// links them. Every build gets its own employee number and type name, so a second build in the same suite is
// never a duplicate, and the PATCH body is valid, so tenant B's 404 comes from the employee lookup.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/employees/:id/documents'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      return inBuilderTx(ctx, scope, async (client) => {
        const employee = await client.query<{ id: string }>(
          `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, employment_type, created_by)
           VALUES ($1, $2, $3, 'Cross tenant documents', 'permanent', $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, 'XT-' + randomUUID().slice(0, 8), ctx.userA],
        );
        const id = employee.rows[0]?.id;
        if (id === undefined) throw new Error('no employee was written');

        const type = await client.query<{ id: string }>(
          `INSERT INTO app.employee_document_types
             (tenant_id, organization_id, name, default_visibility, tracks_expiry, retention_class)
           VALUES ($1, $2, $3, 'shared_with_employee', true, 'employment_file')
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            `Cross tenant document type ${randomUUID().slice(0, 8)}`,
          ],
        );
        const docTypeId = type.rows[0]?.id;
        if (docTypeId === undefined) throw new Error('no document type was written');

        const docId = randomUUID();
        const documentId = randomUUID();
        const versionId = randomUUID();
        await client.query(
          `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id, created_by)
           VALUES ($1, $2, $3, 'employee_document', $4, $5)`,
          [documentId, scope.tenantId, scope.organizationId, docId, ctx.userA],
        );
        await client.query(
          `INSERT INTO app.document_versions
             (id, tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes, storage_key, status, uploaded_by)
           VALUES ($1, $2, $3, $4, 1, 'cross-tenant.pdf', 'application/pdf', 20, $5, 'awaiting_content', $6)`,
          [
            versionId,
            scope.tenantId,
            scope.organizationId,
            documentId,
            `${scope.tenantId}/${versionId}`,
            ctx.userA,
          ],
        );
        await client.query(
          `INSERT INTO app.employee_documents
             (id, tenant_id, organization_id, employee_id, document_id, doc_type_id, visibility, added_by)
           VALUES ($1, $2, $3, $4, $5, $6, 'shared_with_employee', $7)`,
          [docId, scope.tenantId, scope.organizationId, id, documentId, docTypeId, ctx.userA],
        );
        return { id, docId };
      });
    },
    bodies: {
      'PATCH /v1/employees/:id/documents/:docId': {
        expectedVersion: 1,
        document: { visibility: 'shared_with_employee' },
      },
      'POST /v1/employees/:id/documents/:docId/remove': { expectedVersion: 1 },
    },
  },
];
