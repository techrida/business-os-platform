// Record builder of the cross-tenant suite for the employee routes (P7 unit H02): the record, its identity numbers
// and its bank accounts. The identity number and the account are sealed with the app's own keyring, so each reveal
// address names a real, revealable value and tenant B's 404 can only come from the tenant check.
import { randomUUID } from 'node:crypto';

import {
  employeeBankAccountAad,
  employeeIdentifierAad,
} from '../../modules/employees/employees.rules';
import { FieldKeyring } from '../../platform/config/config';
import { FieldCipher } from '../../platform/crypto/field-cipher';
import { inBuilderTx, type CrossTenantBuilder } from './builder';

/** The cipher of the app under test: startApp sets FIELD_ENC_KEYS to one 'kid:base64' key before the builders run. */
function appCipher(): FieldCipher {
  const [kid, key] = (process.env.FIELD_ENC_KEYS ?? '').split(':');
  if (kid === undefined || key === undefined) throw new Error('FIELD_ENC_KEYS is not set');
  return new FieldCipher(new FieldKeyring(kid, kid, new Map([[kid, Buffer.from(key, 'base64')]])));
}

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
        const cipher = appCipher();
        const identifierId = randomUUID();
        await client.query(
          `INSERT INTO app.employee_identifiers
             (id, tenant_id, organization_id, employee_id, kind, value_enc, last4, updated_by)
           VALUES ($1, $2, $3, $4, 'pan', $5, '6789', $6)`,
          [
            identifierId,
            scope.tenantId,
            scope.organizationId,
            id,
            cipher.encrypt('123456789', employeeIdentifierAad(identifierId)),
            ctx.userA,
          ],
        );
        const accountId = randomUUID();
        await client.query(
          `INSERT INTO app.employee_bank_accounts
             (id, tenant_id, organization_id, employee_id, bank_name, account_name, account_number_enc, last4, is_primary, created_by)
           VALUES ($1, $2, $3, $4, 'Cross tenant bank', 'Cross tenant probe', $5, '6789', true, $6)`,
          [
            accountId,
            scope.tenantId,
            scope.organizationId,
            id,
            cipher.encrypt('123456789', employeeBankAccountAad(accountId)),
            ctx.userA,
          ],
        );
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
      // P7 unit H03: valid bodies, so tenant B's 404 comes from the employee lookup, not the body check.
      'POST /v1/employees/:id/positions': {
        positionId: '00000000-0000-4000-8000-000000000002',
        effectiveFrom: '2026-12-01',
        isPrimary: true,
      },
      'POST /v1/employees/:id/managers': {
        managerEmployeeId: '00000000-0000-4000-8000-000000000003',
        kind: 'functional',
        effectiveFrom: '2026-12-01',
      },
      // P7 unit H07: a syntactically valid create body, so tenant B's 404 comes from the employee lookup, not the
      // body check. The type id is a placeholder: it is never read on the refused request.
      'POST /v1/employees/:id/documents': {
        docTypeId: '00000000-0000-4000-8000-000000000004',
        filename: 'cross-tenant.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 20,
      },
    },
  },
];
