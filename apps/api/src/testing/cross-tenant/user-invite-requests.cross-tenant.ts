// Record builder of the cross-tenant suite for user invite requests (migration 0985): a pending approval row requested
// by tenant A's Founder. Tenant B's Founder must not find it on approve, reject or cancel.
import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/admin/users/invite-requests'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      return inBuilderTx(ctx, scope, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.user_invite_requests
             (tenant_id, email, given_name, family_name, roles, level, status, requested_by)
           VALUES ($1, 'cross-tenant-invite@example.test', 'Cross', 'Tenant', ARRAY[$2]::text[], 'staff', 'pending_approval', $3)
           RETURNING id`,
          [scope.tenantId, 'hr', ctx.userA],
        );
        const id = rows[0]?.id;
        if (id === undefined) throw new Error('no invite request was written');
        return { id };
      });
    },
    // Cancelling as the requester succeeds without calling ZITADEL; approval would need the identity provider.
    controlRoute: 'POST /v1/admin/users/invite-requests/:id/cancel',
    bodies: {
      'POST /v1/admin/users/invite-requests/:id/approve': {},
      'POST /v1/admin/users/invite-requests/:id/reject': { reason: 'Cross tenant probe' },
      'POST /v1/admin/users/invite-requests/:id/cancel': {},
    },
  },
];
