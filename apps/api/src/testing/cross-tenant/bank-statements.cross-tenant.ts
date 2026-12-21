import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';
import { bankAccount } from './bank.cross-tenant';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/bank/statements', '/v1/bank/statements/profiles'],
    controlRoute: 'GET /v1/bank/statements/:id',
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const bankAccountId = await bankAccount(ctx);
      const ids = await inBuilderTx(ctx, scope, async (client) => {
        const documentId = randomUUID();
        await client.query(
          `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id, created_by)
           VALUES ($1, $2, $3, 'bank_statement', $4, $5)`,
          [documentId, scope.tenantId, scope.organizationId, bankAccountId, ctx.userA],
        );
        const statement = await client.query<{ id: string }>(
          `INSERT INTO app.bank_statements
             (tenant_id, organization_id, bank_account_id, from_date, to_date, document_id,
              file_name, status, rows, created_by)
           VALUES ($1, $2, $3, '2026-12-01', '2026-12-01', $4, 'cross-tenant.csv', 'previewed', '[]', $5)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, bankAccountId, documentId, ctx.userA],
        );
        await client.query(
          `INSERT INTO app.bank_import_profiles
             (tenant_id, organization_id, bank_account_id, column_map, date_format, amount_style, header_rows)
           VALUES ($1, $2, $3, '{"txnDate":0,"description":1,"amount":2}'::jsonb,
                   'YYYY-MM-DD', 'signed', 1)`,
          [scope.tenantId, scope.organizationId, bankAccountId],
        );
        return { id: statement.rows[0]?.id, documentId };
      });
      if (ids.id === undefined) throw new Error('no bank statement was written');
      return { id: ids.id, bankAccountId };
    },
    bodies: {
      'POST /v1/bank/statements/:id/import': { expectedVersion: 1 },
      'POST /v1/bank/statements/:id/discard': { expectedVersion: 1 },
      'PUT /v1/bank/statements/profiles/:bankAccountId': {
        columnMap: { txnDate: 0, description: 1, amount: 2 },
        dateFormat: 'YYYY-MM-DD',
        amountStyle: 'signed',
        headerRows: 1,
      },
    },
  },
];
