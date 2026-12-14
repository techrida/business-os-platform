import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkAudit } from './check-audit.js';
import { checkTenancy, describeViolations } from './check-tenancy.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';
let testDb: TestDatabase;
let owner: Pool;
beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
});
afterAll(async () => {
  await owner?.end();
  await testDb?.drop();
});
describe('fixed assets on a migrated database', () => {
  it('D1 passes the tenant schema guard', async () => {
    const v = await checkTenancy(owner);
    expect(v, describeViolations(v)).toEqual([]);
  });
  it('D2 passes the audit schema guard', async () => {
    await expect(checkAudit(owner)).resolves.toEqual([]);
  });
  it('D3 has the asset class table and its audit trigger', async () => {
    const r = await owner.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT to_regclass('app.asset_classes') AS table, EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='app.asset_classes'::regclass AND NOT tgisinternal) AS trigger`,
    );
    expect(r.rows[0]).toMatchObject({ table: 'app.asset_classes', trigger: true });
  });
  it('D4 has the fixed asset table and serial source key', async () => {
    const r = await owner.query<{ tablename: string }>(
      `SELECT to_regclass('app.fixed_assets') AS table, to_regclass('app.fixed_assets_tenant_org_receipt_serial_unique') AS serial_key`,
    );
    expect(r.rows[0]).toEqual({
      table: 'app.fixed_assets',
      serial_key: 'app.fixed_assets_tenant_org_receipt_serial_unique',
    });
  });
  it('D5 has assignment history and a single open assignment index', async () => {
    const r = await owner.query<{ table: string; open_index: string }>(
      `SELECT to_regclass('app.asset_assignments') AS table, to_regclass('app.asset_assignments_tenant_org_asset_open_unique') AS open_index`,
    );
    expect(r.rows[0]).toEqual({
      table: 'app.asset_assignments',
      open_index: 'app.asset_assignments_tenant_org_asset_open_unique',
    });
  });
  it('D6 enables row security on each asset table', async () => {
    const r = await owner.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity FROM pg_class WHERE oid IN ('app.asset_classes'::regclass,'app.fixed_assets'::regclass,'app.asset_assignments'::regclass) ORDER BY relname`,
    );
    expect(r.rows).toHaveLength(3);
    expect(r.rows.every((x) => x.relrowsecurity)).toBe(true);
  });
  it('D7 attaches tenant policies to the three asset tables', async () => {
    const r = await owner.query<{ tablename: string }>(
      `SELECT tablename FROM pg_policies WHERE schemaname='app' AND tablename IN ('asset_classes','fixed_assets','asset_assignments') ORDER BY tablename`,
    );
    expect(r.rows.map((x) => x.tablename)).toEqual([
      'asset_assignments',
      'asset_classes',
      'fixed_assets',
    ]);
  });
  it('D8 keeps the asset delete privileges revoked', async () => {
    const r = await owner.query<{ can_delete: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE c.oid='app.fixed_assets'::regclass AND a.grantee=0 AND a.privilege_type='DELETE') AS can_delete`,
    );
    expect(r.rows[0]?.can_delete).toBe(false);
  });
  it('D9 connects journal lines to a fixed asset', async () => {
    const r = await owner.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint WHERE conname='journal_lines_asset_fk'`,
    );
    expect(r.rows).toHaveLength(1);
  });
  it('D10 adds the composite receipt serial parent key', async () => {
    const r = await owner.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint WHERE conname='receipt_serials_tenant_org_id_unique'`,
    );
    expect(r.rows).toHaveLength(1);
  });
  it('D11 installs both immutable-history guard functions', async () => {
    const r = await owner.query<{ proname: string }>(
      `SELECT proname FROM pg_proc WHERE proname IN ('fixed_assets_guard','asset_assignments_guard') ORDER BY proname`,
    );
    expect(r.rows.map((x) => x.proname)).toEqual(['asset_assignments_guard', 'fixed_assets_guard']);
  });
});
