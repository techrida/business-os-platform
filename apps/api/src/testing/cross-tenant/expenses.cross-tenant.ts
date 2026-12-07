// Fixtures for the expense record families.
import { randomUUID } from 'node:crypto';
import { createCostCenter, createExpenseAccount } from '@bos/db';
import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

const version = { expectedVersion: 1 };
async function buildCategory(ctx: CrossTenantContext, withLimit: boolean) {
  const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
  const account = await createExpenseAccount(ctx.ownerPool, scope);
  return inBuilderTx(ctx, scope, async (client) => {
    const category = await client.query<{ id: string }>(
      `INSERT INTO app.expense_categories (tenant_id, organization_id, name, expense_account_id, created_by)
      VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [scope.tenantId, scope.organizationId, `XT ${randomUUID()}`, account.id, ctx.userA],
    );
    const categoryId = category.rows[0]!.id;
    if (!withLimit) return { id: categoryId };
    const limit = await client.query<{ id: string }>(
      `INSERT INTO app.expense_policy_limits (tenant_id, organization_id, category_id, basis, limit_npr, on_breach, effective_from, created_by)
      VALUES ($1,$2,$3,'per_claim',1000,'block','2026-01-01',$4) RETURNING id`,
      [scope.tenantId, scope.organizationId, categoryId, ctx.userA],
    );
    return { id: limit.rows[0]!.id };
  });
}
export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/expenses/categories'],
    build: (ctx) => buildCategory(ctx, false),
    bodies: { 'PATCH /v1/expenses/categories/:id': { ...version, category: { name: 'Probe' } } },
  },
  {
    families: ['/v1/expenses/limits'],
    build: (ctx) => buildCategory(ctx, true),
    bodies: { 'PATCH /v1/expenses/limits/:id': { ...version, limit: { limitNpr: '2000' } } },
  },
  {
    families: ['/v1/expenses/claims'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const { costCenterId } = await createCostCenter(ctx.ownerPool, scope);
      return inBuilderTx(ctx, scope, async (client) => {
        const employee = await client.query<{ id: string }>(
          `INSERT INTO app.employees (tenant_id,organization_id,employee_no,legal_name,employment_type,created_by)
        VALUES ($1,$2,$3,'Cross tenant fixture','permanent',$4) RETURNING id`,
          [scope.tenantId, scope.organizationId, 'XT-' + randomUUID().slice(0, 8), ctx.userA],
        );
        const claim = await client.query<{ id: string }>(
          `INSERT INTO app.expense_claims (tenant_id,organization_id,number,employee_id,purpose,cost_center_id,filed_by)
        VALUES ($1,$2,$3,$4,'Fixture',$5,$6) RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            'EXP-XT-' + randomUUID(),
            employee.rows[0]!.id,
            costCenterId,
            ctx.userA,
          ],
        );
        return { id: claim.rows[0]!.id };
      });
    },
    bodies: {
      'PATCH /v1/expenses/claims/:id': { ...version, claim: { purpose: 'Probe' } },
      'PUT /v1/expenses/claims/:id/lines': { ...version, lines: [] },
      'POST /v1/expenses/claims/:id/submit': version,
      'POST /v1/expenses/claims/:id/cancel': version,
    },
  },
];
