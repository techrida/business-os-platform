// Tenant A asset class and draft asset used to prove fixed asset routes never cross tenant boundaries.
import { randomUUID } from 'node:crypto';
import { inBuilderTx, type CrossTenantBuilder } from './builder';
export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/asset-classes', '/v1/assets'],
    build: (ctx) =>
      inBuilderTx(ctx, ctx.tenantA, async (client) => {
        const suffix = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase();
        const cls = await client.query<{ id: string }>(
          `INSERT INTO app.asset_classes(tenant_id,organization_id,name,method,useful_life_months) VALUES($1,$2,$3,'straight_line',60) RETURNING id`,
          [ctx.tenantA.tenantId, ctx.tenantA.organizationId, `XT-${suffix}`],
        );
        const id = await client.query<{ id: string }>(
          `INSERT INTO app.fixed_assets(tenant_id,organization_id,number,seq,fiscal_year,name,asset_class_id,acquired_on,cost) VALUES($1,$2,$3,$4,'2083',$5,$6,'2026-01-01','100.00') RETURNING id`,
          [
            ctx.tenantA.tenantId,
            ctx.tenantA.organizationId,
            `FA-2083-${suffix}`,
            parseInt(suffix.slice(0, 6), 16) + 1,
            `Cross tenant ${suffix}`,
            cls.rows[0]!.id,
          ],
        );
        return { id: id.rows[0]!.id, classId: cls.rows[0]!.id };
      }),
    bodies: {
      'PATCH /v1/asset-classes/:id': { expectedVersion: 1, assetClass: { name: 'Probe' } },
      'POST /v1/asset-classes/:id/retire': { expectedVersion: 1 },
      'PATCH /v1/assets/:id': { expectedVersion: 1, asset: { name: 'Probe' } },
      'POST /v1/assets/:id/activate': { expectedVersion: 1, inServiceOn: '2026-01-01' },
      'POST /v1/assets/:id/assign': {
        expectedVersion: 1,
        holderKind: 'location',
        holderLabel: 'Cross-tenant probe',
        fromDate: '2026-01-01',
      },
      'POST /v1/assets/:id/dispose': {
        expectedVersion: 1,
        disposedOn: '2026-01-01',
        kind: 'scrap',
        proceeds: '0.00',
      },
    },
  },
];
