// Record builders of the cross-tenant suite for the chart of accounts routes (P7 unit F04): a postable account of
// tenant A for PATCH /:id and POST /:id/retire, and a pending chart change for POST /config-changes/:id/withdraw.
// Every build gets its own account code, so the suite can build twice per run.
import { randomUUID } from 'node:crypto';

import { canonicalSha256 } from '../../platform/hashing/canonical-json';
import { inBuilderTx, type CrossTenantBuilder } from './builder';

const scopeOf = (ctx: Parameters<CrossTenantBuilder['build']>[0]) => ({
  tenantId: ctx.tenantA.tenantId,
  organizationId: ctx.tenantA.organizationId,
});

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/gl/accounts'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const account = await client.query<{ id: string }>(
          `INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, effective_from)
           VALUES ($1, $2, $3, 'Cross tenant probe', 'asset', 'debit', '2026-01-01')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `X${randomUUID().slice(0, 8)}`],
        );
        return { id: account.rows[0]!.id };
      });
    },
    bodies: {
      'PATCH /v1/gl/accounts/:id': { expectedVersion: 1, account: { name: 'Cross tenant probe' } },
      'POST /v1/gl/accounts/:id/retire': { expectedVersion: 1, effectiveTo: '2026-12-31' },
      'POST /v1/gl/accounts/:id/ledger/export': { from: '2026-01-01', to: '2026-12-31' },
    },
    queries: {
      'GET /v1/gl/accounts/:id/ledger': { from: '2026-01-01', to: '2026-12-31' },
    },
  },
  {
    families: ['/v1/gl/config-changes'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const payload = { kind: 'template_load', body: { template: 'default' } };
        const summary = 'Load the default chart of accounts';
        const change = await client.query<{ id: string }>(
          `INSERT INTO app.gl_config_changes (tenant_id, organization_id, kind, payload, summary, requested_by)
           VALUES ($1, $2, 'template_load', $3::jsonb, $4, $5)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, JSON.stringify(payload), summary, ctx.userA],
        );
        const id = change.rows[0]!.id;
        // Withdrawal cancels the linked open approval as part of the same transaction.
        // Use the entity's seeded published workflow, and an active Finance step.
        const snapshot = { kind: payload.kind, summary, payload, references: [] };
        const approval = await client.query<{ id: string }>(
          `INSERT INTO app.approval_requests (tenant_id, organization_id, definition_id, workflow_version_id,
              document_type, document_id, document_number, title, snapshot, snapshot_sha256, facts,
              requester_user_id, sod_user_ids, status, current_seq)
           SELECT $1, $2, d.id, d.current_version_id, 'gl_config_change', $3, $4, $5, $6::jsonb, $7,
                  '{"kind":"template_load"}'::jsonb, $8, ARRAY[$8]::uuid[], 'pending', 1
           FROM app.workflow_definitions d
           WHERE d.tenant_id = $1 AND d.organization_id = $2 AND d.key = 'gl_config_change'
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            id,
            `XGL-${randomUUID()}`,
            summary,
            JSON.stringify(snapshot),
            canonicalSha256(snapshot),
            ctx.userA,
          ],
        );
        const approvalId = approval.rows[0]!.id;
        await client.query(
          `INSERT INTO app.approval_steps (tenant_id, organization_id, request_id, seq, kind, role_key, reason, status, activated_at)
           VALUES ($1, $2, $3, 1, 'role', 'finance', 'Finance approves chart of accounts changes', 'active', now())`,
          [scope.tenantId, scope.organizationId, approvalId],
        );
        await client.query(
          `UPDATE app.gl_config_changes SET approval_request_id = $1
           WHERE tenant_id = $2 AND organization_id = $3 AND id = $4`,
          [approvalId, scope.tenantId, scope.organizationId, id],
        );
        return { id };
      });
    },
    bodies: {
      'POST /v1/gl/config-changes/:id/withdraw': { expectedVersion: 1 },
    },
  },
];
