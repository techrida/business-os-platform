// Record builders of the cross-tenant suite for the catalogue routes (P7 S20). Items and categories each take
// `:id`, so each family gets its own builder.
import {
  inBuilderTx,
  type CrossTenantBuilder,
  type CrossTenantContext,
} from '../../testing/cross-tenant/builder';

/** A fresh `XTC-...` category of tenant A: every build makes its own rows, so a repeat never collides. */
async function newCategory(ctx: CrossTenantContext): Promise<string> {
  return inBuilderTx(ctx, ctx.tenantA, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.catalog_categories (tenant_id, code, name)
       VALUES ($1, 'XTC-' || substr(md5(random()::text), 1, 8), 'Cross tenant category')
       RETURNING id`,
      [ctx.tenantA.tenantId],
    );
    return rows[0]!.id;
  });
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/catalogue/items'],
    build: async (ctx) => {
      const categoryId = await newCategory(ctx);
      const id = await inBuilderTx(ctx, ctx.tenantA, async (client) => {
        const unit = await client.query<{ id: string }>(
          `SELECT id FROM app.sales_units WHERE tenant_id = $1 ORDER BY lower(code), id LIMIT 1`,
          [ctx.tenantA.tenantId],
        );
        const unitId =
          unit.rows[0]?.id ??
          (
            await client.query<{ id: string }>(
              `INSERT INTO app.sales_units (tenant_id, code) VALUES ($1, 'XTU') RETURNING id`,
              [ctx.tenantA.tenantId],
            )
          ).rows[0]!.id;
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.catalog_items (tenant_id, code, name, item_type, unit_id, category_id)
           VALUES ($1, 'XTI-' || substr(md5(random()::text), 1, 8), 'Cross tenant item', 'non_stock', $2, $3)
           RETURNING id`,
          [ctx.tenantA.tenantId, unitId, categoryId],
        );
        return rows[0]!.id;
      });
      return { id };
    },
    bodies: {
      'PATCH /v1/catalogue/items/:id': { name: 'Probe', expectedVersion: 1 },
      'POST /v1/catalogue/items/:id/retire': { expectedVersion: 1 },
      'POST /v1/catalogue/items/:id/restore': { expectedVersion: 1 },
      'POST /v1/catalogue/items/:id/prices': {
        currency: 'NPR',
        unitPrice: '1.00',
        effectiveFrom: '2026-01-01',
      },
    },
  },
  {
    families: ['/v1/catalogue/categories'],
    build: async (ctx) => ({ id: await newCategory(ctx) }),
    bodies: {
      'PATCH /v1/catalogue/categories/:id': { name: 'Probe', expectedVersion: 1 },
    },
  },
];
