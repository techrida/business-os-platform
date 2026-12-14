// Builders for attendance check-ins, leave requests and webhook subscriptions/deliveries. Their
// control calls read or mutate a real tenant A record so a tenant B refusal exercises scoped lookup.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

const scopeOf = (ctx: CrossTenantContext, tenant = ctx.tenantA) => ({
  tenantId: tenant.tenantId,
  organizationId: tenant.organizationId,
});

async function employeeForUser(
  client: import('pg').PoolClient,
  ctx: CrossTenantContext,
  tenant: CrossTenantContext['tenantA'],
  userId: string,
): Promise<string> {
  const scope = scopeOf(ctx, tenant);
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM app.employees WHERE tenant_id = $1 AND organization_id = $2 AND user_id = $3
       AND status <> 'exited' LIMIT 1`,
    [scope.tenantId, scope.organizationId, userId],
  );
  if (existing.rows[0]?.id !== undefined) return existing.rows[0].id;
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO app.employees
       (tenant_id, organization_id, employee_no, user_id, legal_name, employment_type, status, created_by)
     VALUES ($1, $2, $3, $4, 'Cross tenant check-in', 'permanent', 'active', $4)
     RETURNING id`,
    [scope.tenantId, scope.organizationId, `XT-${randomUUID()}`, userId],
  );
  const id = inserted.rows[0]?.id;
  if (id === undefined) throw new Error('no check-in employee was written');
  return id;
}

async function buildSubscription(
  ctx: CrossTenantContext,
  client: import('pg').PoolClient,
): Promise<string> {
  const scope = scopeOf(ctx);
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO app.webhook_subscriptions
       (tenant_id, organization_id, name, url, secret_ciphertext, event_types, created_by)
     VALUES ($1, $2, $3, 'https://example.com/webhook', $4, ARRAY['approval.decided'], $5)
     RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      `Cross tenant ${randomUUID()}`,
      Buffer.from('test-secret'),
      ctx.userA,
    ],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('no webhook subscription was written');
  return id;
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/attendance/checkins'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const employeeId = await employeeForUser(client, ctx, ctx.tenantA, ctx.userA);
        if (ctx.userB !== undefined) {
          await employeeForUser(client, ctx, ctx.tenantB, ctx.userB);
        }
        const existingConsent = await client.query<{ id: string }>(
          `SELECT id FROM app.attendance_consents WHERE tenant_id = $1 AND organization_id = $2
             AND employee_id = $3 AND withdrawn_at IS NULL LIMIT 1`,
          [scope.tenantId, scope.organizationId, employeeId],
        );
        const consent = existingConsent.rows[0]
          ? existingConsent
          : await client.query<{ id: string }>(
              `INSERT INTO app.attendance_consents
                 (tenant_id, organization_id, employee_id, consent_version, text_sha256)
               VALUES ($1, $2, $3, 1, repeat('a', 64)) RETURNING id`,
              [scope.tenantId, scope.organizationId, employeeId],
            );
        const consentId = consent.rows[0]?.id;
        if (consentId === undefined) throw new Error('no check-in consent was written');

        const checkinId = randomUUID();
        const documentId = randomUUID();
        const versionId = randomUUID();
        await client.query(
          `INSERT INTO app.attendance_checkins
             (id, tenant_id, organization_id, employee_id, direction, work_date, client_time,
              location_status, photo_status, work_mode, consent_id)
           VALUES ($1, $2, $3, $4, 'in', CURRENT_DATE, now(), 'not_collected', 'pending', 'office', $5)`,
          [checkinId, scope.tenantId, scope.organizationId, employeeId, consentId],
        );
        await client.query(
          `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id, created_by)
           VALUES ($1, $2, $3, 'attendance_checkin', $4, $5)`,
          [documentId, scope.tenantId, scope.organizationId, checkinId, ctx.userA],
        );
        await client.query(
          `INSERT INTO app.document_versions
             (id, tenant_id, organization_id, document_id, version, filename, declared_mime,
              size_bytes, storage_key, status, uploaded_by)
           VALUES ($1, $2, $3, $4, 1, 'cross-tenant.png', 'image/png', 20, $5, 'awaiting_content', $6)`,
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
          `INSERT INTO app.settings (tenant_id, organization_id, key, version, value, created_by)
           VALUES ($1, $2, 'people.retention.checkin_photo', 1, '6'::jsonb, $3)
           ON CONFLICT (tenant_id, organization_id, key, version) DO NOTHING`,
          [scope.tenantId, scope.organizationId, ctx.userA],
        );
        return { id: checkinId, documentId };
      });
    },
    body: (key, params) =>
      key === 'POST /v1/attendance/checkins/:id/photo'
        ? { documentId: params.documentId }
        : undefined,
    controlRoute: 'POST /v1/attendance/checkins/:id/photo',
  },
  {
    families: ['/v1/leave/requests'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const employee = await client.query<{ id: string }>(
          `INSERT INTO app.employees
             (tenant_id, organization_id, employee_no, legal_name, employment_type, status, created_by)
           VALUES ($1, $2, $3, 'Cross tenant leave', 'permanent', 'active', $4) RETURNING id`,
          [scope.tenantId, scope.organizationId, `XT-${randomUUID()}`, ctx.userA],
        );
        const employeeId = employee.rows[0]?.id;
        if (employeeId === undefined) throw new Error('no leave employee was written');
        const leaveType = await client.query<{ id: string }>(
          `INSERT INTO app.leave_types (tenant_id, organization_id, key, name, paid, status, created_by)
           VALUES ($1, $2, $3, 'Cross tenant leave', true, 'active', $4) RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            'xt_' + randomUUID().replaceAll('-', '').slice(0, 8),
            ctx.userA,
          ],
        );
        const leaveTypeId = leaveType.rows[0]?.id;
        if (leaveTypeId === undefined) throw new Error('no leave type was written');
        const request = await client.query<{ id: string }>(
          `INSERT INTO app.leave_requests
             (tenant_id, organization_id, number, employee_id, leave_type_id, start_date, end_date,
              days_counted, filed_by)
           VALUES ($1, $2, $3, $4, $5, DATE '2027-01-04', DATE '2027-01-04', 1, $6)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            `XT-${randomUUID()}`,
            employeeId,
            leaveTypeId,
            ctx.userA,
          ],
        );
        const id = request.rows[0]?.id;
        if (id === undefined) throw new Error('no leave request was written');
        return { id, leaveTypeId };
      });
    },
    body: (key, params) =>
      key === 'PATCH /v1/leave/requests/:id'
        ? {
            expectedVersion: 1,
            request: {
              leaveTypeId: params.leaveTypeId,
              startDate: '2027-01-04',
              endDate: '2027-01-04',
              startPart: 'full',
              endPart: 'full',
            },
          }
        : undefined,
    bodies: {
      'POST /v1/leave/requests/:id/submit': { expectedVersion: 1 },
      'POST /v1/leave/requests/:id/cancel': { expectedVersion: 1 },
      'POST /v1/leave/requests/:id/cancel-request': {
        expectedVersion: 1,
        reason: 'Cross tenant probe',
      },
      'POST /v1/leave/requests/:id/cancel-request/decide': {
        expectedVersion: 1,
        decision: 'accept',
      },
      'POST /v1/leave/requests/:id/evidence-seen': { expectedVersion: 1 },
    },
  },
  {
    families: ['/v1/webhooks'],
    build: async (ctx) =>
      inBuilderTx(ctx, scopeOf(ctx), async (client) => ({
        id: await buildSubscription(ctx, client),
      })),
    bodies: {
      'PATCH /v1/webhooks/:id': { version: 1, name: 'Cross tenant webhook' },
    },
  },
  {
    families: ['/v1/webhooks/deliveries'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const subscriptionId = await buildSubscription(ctx, client);
        const event = await client.query<{ id: string }>(
          `INSERT INTO app.domain_events
             (tenant_id, organization_id, type, entity_type, entity_id, payload,
              actor_kind, actor_id, correlation_id)
           VALUES ($1, $2, 'approval.decided', 'cross_tenant_probe', $3, '{}'::jsonb,
                   'system', 'system:cross-tenant-builder', $4) RETURNING id`,
          [scope.tenantId, scope.organizationId, randomUUID(), `cross-tenant:${randomUUID()}`],
        );
        const eventId = event.rows[0]?.id;
        if (eventId === undefined) throw new Error('no webhook event was written');
        const delivery = await client.query<{ id: string }>(
          `INSERT INTO app.webhook_deliveries
             (tenant_id, organization_id, subscription_id, event_id, status, attempts)
           VALUES ($1, $2, $3, $4, 'dead', 1) RETURNING id`,
          [scope.tenantId, scope.organizationId, subscriptionId, eventId],
        );
        const id = delivery.rows[0]?.id;
        if (id === undefined) throw new Error('no webhook delivery was written');
        return { id };
      });
    },
  },
];
