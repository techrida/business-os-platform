// Record builder of the cross-tenant suite for the contract routes (unit C14): one NDA contract of tenant A with its
// draft version 1, addressed as { id, vid }. The contract and its version point at each other; the current-version FK
// is deferred, so the contract, the version and the link are written in one transaction.
import { randomUUID } from 'node:crypto';

import { CONTRACT_CONSENT_TEXT_VERSION, DEFAULT_TEMPLATE_SIGNATURE_BLOCK } from '@bos/contracts';
import { createParty } from '@bos/db';

import type { CrossTenantBuilder } from './builder';
import { inBuilderTx } from './builder';

const BLOCKS = [
  { key: 'parties', title: 'Parties', body: 'Cross tenant probe.', shown: true },
] as const;

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/contracts', '/v1/contracts/:id/versions', '/v1/contract-signature-requests'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const { partyId: customerId } = await createParty(ctx.ownerPool, {
        tenantId: scope.tenantId,
        kind: 'customer',
        organizationId: scope.organizationId,
      });
      return inBuilderTx(ctx, scope, async (client) => {
        await client.query(
          `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, country, address_line,
             address_city)
           VALUES ($1, $2, $3, 'Cross Tenant Probe Pvt. Ltd.', 'cross tenant probe', 'NP', '1 Probe Road',
                   'Kathmandu')`,
          [customerId, scope.tenantId, `CUS-${customerId.slice(0, 8)}`],
        );
        const { rows: template } = await client.query<{ id: string }>(
          `INSERT INTO app.document_templates (tenant_id, organization_id, document_type, contract_type, name,
             status, layout, blocks, signature_block, published_at)
           VALUES ($1, $2, 'contract', 'nda', 'Cross tenant probe', 'published', 'banded', $3::jsonb, $4::jsonb, now())
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            JSON.stringify(BLOCKS),
            JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK),
          ],
        );
        const templateId = template[0]!.id;
        // The suite builds more than once in the same organisation: every build takes the next number of the year.
        const { rows: contract } = await client.query<{ id: string }>(
          `WITH next AS (
             SELECT coalesce(max(seq), 0) + 1 AS seq FROM app.contracts
              WHERE tenant_id = $1 AND organization_id = $2 AND fiscal_year = '2083/84')
           INSERT INTO app.contracts (tenant_id, organization_id, number, seq, fiscal_year, contract_type,
             customer_party_id, title, owner_user_id, created_by)
           SELECT $1, $2, 'CON-2083/84-' || lpad(next.seq::text, 5, '0'), next.seq, '2083/84', 'nda', $3,
                  'Cross tenant probe', $4, $4
             FROM next
           RETURNING id`,
          [scope.tenantId, scope.organizationId, customerId, ctx.userA],
        );
        const id = contract[0]!.id;
        const snapshot = {
          templateId,
          name: 'Cross tenant probe',
          layout: 'banded',
          blocks: BLOCKS,
          signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
          takenAt: new Date().toISOString(),
        };
        const clauses = BLOCKS.map(({ key, title, body }) => ({ key, title, body }));
        const { rows: version } = await client.query<{ id: string }>(
          `INSERT INTO app.contract_versions (tenant_id, organization_id, contract_id, version_no, status,
             template_id, template_snapshot, clauses, created_by)
           VALUES ($1, $2, $3, 1, 'draft', $4, $5::jsonb, $6::jsonb, $7)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            id,
            templateId,
            JSON.stringify(snapshot),
            JSON.stringify(clauses),
            ctx.userA,
          ],
        );
        const vid = version[0]!.id;
        await client.query('UPDATE app.contracts SET current_version_id = $1 WHERE id = $2', [
          vid,
          id,
        ]);
        await client.query(
          `UPDATE app.contract_versions SET status = 'approved', render_state = 'rendered',
             rendered_sha256 = $2 WHERE id = $1`,
          [vid, Buffer.alloc(32, 7)],
        );
        await client.query(
          `UPDATE app.contract_versions SET status = 'out_for_signature' WHERE id = $1`,
          [vid],
        );
        const { rows: request } = await client.query<{ id: string }>(
          `INSERT INTO app.contract_signature_requests
             (tenant_id, organization_id, contract_version_id, document_sha256, expires_at, sent_by)
           VALUES ($1, $2, $3, $4, now() + interval '1 day', $5)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, vid, Buffer.alloc(32, 7), ctx.userA],
        );
        const rid = request[0]!.id;
        await client.query(
          `INSERT INTO app.contract_signers
             (tenant_id, organization_id, request_id, seq, party, user_id, name, email)
           VALUES ($1, $2, $3, 1, 'company', $4, 'Cross Tenant Probe', 'cross-tenant@example.test')`,
          [scope.tenantId, scope.organizationId, rid, ctx.userA],
        );
        return {
          id,
          vid,
          rid,
          customerUserId: ctx.portalA.userId,
          companyUserId: ctx.userA,
        };
      });
    },
    bodies: {
      'PATCH /v1/contracts/:id/versions/:vid': {
        clauses: [{ key: 'a', title: 'A', body: 'x' }],
        expectedVersion: 1,
      },
      'POST /v1/contracts/:id/versions/:vid/submit': { expectedVersion: 1 },
      'POST /v1/contracts/:id/versions/:vid/discard': { expectedVersion: 1 },
      'POST /v1/contracts/:id/revise': { reason: 'Cross tenant probe', expectedVersion: 1 },
      'POST /v1/contracts/:id/terminate': { reason: 'Cross tenant probe', expectedVersion: 1 },
    },
    body: (key: string, params: Readonly<Record<string, string>>) => {
      if (key === 'POST /v1/contracts/:id/versions/:vid/signature-requests') {
        return {
          expectedVersion: 1,
          signers: [
            { party: 'customer', userId: params.customerUserId, title: null },
            { party: 'company', userId: params.companyUserId, title: null },
          ],
        };
      }
      if (key === 'POST /v1/contracts/:id/versions/:vid/signed-copy') {
        return {
          documentId: params.id,
          signedOn: '2026-12-14',
          signerNames: 'Cross Tenant Probe',
          expectedVersion: 1,
        };
      }
      if (key === 'POST /v1/contract-signature-requests/:rid/countersign') {
        return {
          method: 'typed',
          typedName: 'Cross Tenant Probe',
          consent: true,
          consentTextVersion: CONTRACT_CONSENT_TEXT_VERSION,
          documentSha256: Buffer.alloc(32, 7).toString('hex'),
        };
      }
      if (key === 'POST /v1/contract-signature-requests/:rid/void') {
        return { reason: 'Cross tenant probe', expectedVersion: 1 };
      }
      return undefined;
    },
  },
  {
    families: ['/v1/portal/contracts', '/v1/portal/contracts/:id/signature-image/:docId/versions'],
    controlRoute: 'GET /v1/portal/contracts/:id',
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const customerId = ctx.portalA.partyId;
      return inBuilderTx(ctx, scope, async (client) => {
        await client.query(
          `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, country, address_line,
             address_city)
           VALUES ($1, $2, $3, 'Portal Cross Tenant Probe Pvt. Ltd.', 'portal cross tenant probe', 'NP',
                   '1 Probe Road', 'Kathmandu')
           ON CONFLICT (id) DO NOTHING`,
          [customerId, scope.tenantId, `CUS-${customerId.slice(0, 8)}`],
        );
        const { rows: template } = await client.query<{ id: string }>(
          `INSERT INTO app.document_templates (tenant_id, organization_id, document_type, contract_type, name,
             status, layout, blocks, signature_block, published_at)
           VALUES ($1, $2, 'contract', 'nda', 'Portal cross tenant probe', 'published', 'banded', $3::jsonb,
                   $4::jsonb, now())
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            JSON.stringify(BLOCKS),
            JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK),
          ],
        );
        const templateId = template[0]!.id;
        const { rows: contract } = await client.query<{ id: string }>(
          `WITH next AS (
             SELECT coalesce(max(seq), 0) + 1 AS seq FROM app.contracts
              WHERE tenant_id = $1 AND organization_id = $2 AND fiscal_year = '2083/84')
           INSERT INTO app.contracts (tenant_id, organization_id, number, seq, fiscal_year, contract_type,
             customer_party_id, title, owner_user_id, created_by)
           SELECT $1, $2, 'CON-PORTAL-2083/84-' || lpad(next.seq::text, 5, '0'), next.seq, '2083/84', 'nda',
                  $3, 'Portal cross tenant probe', $4, $4
             FROM next
           RETURNING id`,
          [scope.tenantId, scope.organizationId, customerId, ctx.userA],
        );
        const id = contract[0]!.id;
        const snapshot = {
          templateId,
          name: 'Portal cross tenant probe',
          layout: 'banded',
          blocks: BLOCKS,
          signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
          takenAt: new Date().toISOString(),
        };
        const clauses = BLOCKS.map(({ key, title, body }) => ({ key, title, body }));
        const { rows: version } = await client.query<{ id: string }>(
          `INSERT INTO app.contract_versions (tenant_id, organization_id, contract_id, version_no, status,
             template_id, template_snapshot, clauses, created_by)
           VALUES ($1, $2, $3, 1, 'draft', $4, $5::jsonb, $6::jsonb, $7)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            id,
            templateId,
            JSON.stringify(snapshot),
            JSON.stringify(clauses),
            ctx.userA,
          ],
        );
        const vid = version[0]!.id;
        await client.query('UPDATE app.contracts SET current_version_id = $1 WHERE id = $2', [
          vid,
          id,
        ]);
        await client.query(
          `UPDATE app.contract_versions SET status = 'approved', render_state = 'rendered',
             rendered_sha256 = $2 WHERE id = $1`,
          [vid, Buffer.alloc(32, 7)],
        );
        await client.query('UPDATE app.contract_versions SET status = $1 WHERE id = $2', [
          'out_for_signature',
          vid,
        ]);
        const { rows: request } = await client.query<{ id: string }>(
          `INSERT INTO app.contract_signature_requests
             (tenant_id, organization_id, contract_version_id, document_sha256, expires_at, sent_by)
           VALUES ($1, $2, $3, $4, now() + interval '1 day', $5)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, vid, Buffer.alloc(32, 7), ctx.userA],
        );
        const rid = request[0]!.id;
        const { rows: signer } = await client.query<{ id: string }>(
          `INSERT INTO app.contract_signers
             (tenant_id, organization_id, request_id, seq, party, user_id, name, email)
           VALUES ($1, $2, $3, 1, 'customer', $4, 'Portal Cross Tenant Probe',
                   'portal-cross-tenant@example.test')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, rid, ctx.portalA.userId],
        );
        const signerId = signer[0]!.id;
        const docId = randomUUID();
        const verId = randomUUID();
        await client.query(
          `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id, created_by)
           VALUES ($1, $2, $3, 'contract_signer', $4, $5)`,
          [docId, scope.tenantId, scope.organizationId, signerId, ctx.portalA.userId],
        );
        await client.query(
          `INSERT INTO app.document_versions
             (id, tenant_id, organization_id, document_id, version, filename, declared_mime,
              size_bytes, storage_key, status, uploaded_by)
           VALUES ($1, $2, $3, $4, 1, 'signature.png', 'image/png', 128, $5,
                   'awaiting_content', $6)`,
          [
            verId,
            scope.tenantId,
            scope.organizationId,
            docId,
            `${scope.tenantId}/${verId}`,
            ctx.portalA.userId,
          ],
        );
        return {
          id,
          vid,
          rid,
          docId,
          verId,
          customerUserId: ctx.portalA.userId,
          companyUserId: ctx.userA,
        };
      });
    },
    body: (key, _params) => {
      if (key === 'POST /v1/portal/contracts/:id/sign') {
        return {
          method: 'typed',
          typedName: 'Portal Cross Tenant Probe',
          consent: true,
          consentTextVersion: CONTRACT_CONSENT_TEXT_VERSION,
          documentSha256: Buffer.alloc(32, 7).toString('hex'),
          code: '123456',
        };
      }
      if (key === 'POST /v1/portal/contracts/:id/decline') {
        return { reason: 'Cross tenant probe' };
      }
      if (key === 'POST /v1/portal/contracts/:id/signature-image') {
        return { filename: 'signature.png', declaredMime: 'image/png', sizeBytes: 128 };
      }
      return undefined;
    },
  },
];
