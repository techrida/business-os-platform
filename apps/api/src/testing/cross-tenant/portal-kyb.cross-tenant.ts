import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { CHECKLIST_ITEM_KEYS } from '@bos/contracts';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

const PDF = Buffer.from('%PDF-1.4\n% cross-tenant portal kyb fixture\n');
const REQUIRED = new Set([
  'registration_certificate',
  'pan_vat_certificate',
  'authorised_signatory_id',
]);

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/portal/kyb/documents'],
    controlRoute: 'GET /v1/portal/kyb/documents/:documentId/file',
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const filesRoot = ctx.filesRoot;
      if (filesRoot === undefined) {
        throw new Error('cross-tenant portal KYB builder: filesRoot is not set');
      }
      return inBuilderTx(ctx, scope, async (client) => {
        await client.query(
          `INSERT INTO app.customers (id, tenant_id, relationship)
           VALUES ($1, $2, 'prospect') ON CONFLICT (id) DO NOTHING`,
          [ctx.portalA.partyId, scope.tenantId],
        );
        const documentId = randomUUID();
        const versionId = randomUUID();
        const checklist = CHECKLIST_ITEM_KEYS.map((key) => ({
          key,
          required: REQUIRED.has(key),
          status: key === 'registration_certificate' ? 'accepted' : 'missing',
          documentId: key === 'registration_certificate' ? documentId : null,
          expiresOn: null,
        }));
        const { rows: caseRows } = await client.query<{ id: string }>(
          `INSERT INTO app.verification_cases
             (tenant_id, party_id, party_kind, status, review_policy, checklist, review_round,
              submitted_by_user_id, submitted_at, reviewer_user_id, decided_at, version)
           VALUES ($1, $2, 'customer', 'approved', 'document_review_v1', $3::jsonb, 1,
                   $4, now(), $5, now(), 1)
           ON CONFLICT (tenant_id, party_id) DO UPDATE SET
             party_kind = 'customer', status = 'approved', review_policy = 'document_review_v1',
             checklist = $3::jsonb, review_round = 1, submitted_by_user_id = $4, submitted_at = now(),
             reviewer_user_id = $5, decided_at = now(), reason = NULL, updated_at = now()
           RETURNING id`,
          [
            scope.tenantId,
            ctx.portalA.partyId,
            JSON.stringify(checklist),
            ctx.portalA.userId,
            ctx.userA,
          ],
        );
        const caseId = caseRows[0]!.id;
        await client.query(
          `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id, created_by)
           VALUES ($1, $2, $3, 'verification_case', $4, $5)`,
          [documentId, scope.tenantId, scope.organizationId, caseId, ctx.portalA.userId],
        );
        await client.query(
          `INSERT INTO app.document_versions
             (id, tenant_id, organization_id, document_id, version, filename, declared_mime,
              detected_mime, size_bytes, storage_key, status, scan_engine, scanned_at, uploaded_by)
           VALUES ($1, $2, $3, $4, 1, 'certificate.pdf', 'application/pdf', 'application/pdf',
                   $5, $6, 'clean', 'generated', now(), $7)`,
          [
            versionId,
            scope.tenantId,
            scope.organizationId,
            documentId,
            PDF.length,
            `${scope.tenantId}/${versionId}`,
            ctx.portalA.userId,
          ],
        );
        await client.query(`UPDATE app.documents SET current_version_id = $1 WHERE id = $2`, [
          versionId,
          documentId,
        ]);
        const dir = join(filesRoot, 'clean', scope.tenantId);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, versionId), PDF);
        return { documentId };
      });
    },
  },
];
