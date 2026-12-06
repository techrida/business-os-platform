// Record builder of the cross-tenant suite for the employee routes (P7 unit H02): the record, its identity numbers
// and its bank accounts. The account bytes are never decrypted on the paths the suite calls.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

const VERSION_ONLY = { expectedVersion: 1 };

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/employees', '/v1/employees/:id/identifiers', '/v1/employees/:id/bank-accounts'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      return inBuilderTx(ctx, scope, async (client) => {
        // The suite builds more than once: every build gets its own employee number.
        const employee = await client.query<{ id: string }>(
          `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, employment_type, created_by)
           VALUES ($1, $2, $3, 'Cross tenant probe', 'permanent', $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, 'XT-' + randomUUID().slice(0, 8), ctx.userA],
        );
        const id = employee.rows[0]?.id;
        if (id === undefined) throw new Error('no employee was written');
        const account = await client.query<{ id: string }>(
          `INSERT INTO app.employee_bank_accounts
             (tenant_id, organization_id, employee_id, bank_name, account_name, account_number_enc, last4, is_primary, created_by)
           VALUES ($1, $2, $3, 'Cross tenant bank', 'Cross tenant probe', '\\x00'::bytea, '6789', true, $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, id, ctx.userA],
        );
        const accountId = account.rows[0]?.id;
        if (accountId === undefined) throw new Error('no bank account was written');
        return { id, kind: 'pan', accountId };
      });
    },
    bodies: {
      'PATCH /v1/employees/:id': {
        expectedVersion: 1,
        employee: { preferredName: 'Cross tenant probe' },
      },
      'PATCH /v1/employees/:id/personal': {
        expectedVersion: 1,
        personal: { gender: 'undisclosed' },
      },
      'POST /v1/employees/:id/activate': VERSION_ONLY,
      'POST /v1/employees/:id/suspend': { expectedVersion: 1, reason: 'Cross tenant probe' },
      'POST /v1/employees/:id/resume': VERSION_ONLY,
      'POST /v1/employees/:id/exit': {
        expectedVersion: 1,
        exitDate: '2026-12-01',
        exitReason: 'Cross tenant probe',
      },
      'POST /v1/employees/:id/rehire': {
        employeeNo: 'XT-REHIRE',
        joinDate: '2026-12-01',
        employmentType: 'permanent',
        linkUser: false,
      },
      'POST /v1/employees/:id/link-user': {
        expectedVersion: 1,
        userId: '00000000-0000-4000-8000-000000000001',
      },
      // Sent as the query string (sendAs).
      'DELETE /v1/employees/:id/link-user': VERSION_ONLY,
      'POST /v1/employees/:id/bank-accounts': {
        bankName: 'Cross tenant bank',
        accountName: 'Cross tenant probe',
        accountNumber: '123456789',
        isPrimary: false,
      },
      'PUT /v1/employees/:id/identifiers/:kind': { value: '123456789' },
      'POST /v1/employees/:id/bank-accounts/:accountId/retire': VERSION_ONLY,
      'POST /v1/employees/:id/bank-accounts/:accountId/set-primary': VERSION_ONLY,
    },
  },
];
