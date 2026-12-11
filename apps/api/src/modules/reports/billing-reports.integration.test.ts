import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { reportsFixture } from './test/c05.fixture';
vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });
let testDb: TestDatabase;
let pool: Pool;
let ownerPool: Pool;
let db: ReturnType<typeof drizzle>;
beforeAll(async () => {
 testDb = await createTestDatabase();
 pool = new Pool({ connectionString: testDb.appUrl, max: 4 });
 ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
 db = drizzle({ client: pool });
});
afterAll(async () => { await pool?.end(); await ownerPool?.end(); await testDb?.drop(); });

import { ReportResultSchema } from '@bos/contracts';
import { createProjectsFixture } from '../projects/test/projects.fixture';
import { ReportsService } from './reports.service';
import { ReportsModule } from './reports.module';
type World = Awaited<ReturnType<typeof reportsFixture>>;
async function document(w: World, total: string, currency = 'NPR', kind = 'tax_invoice', status = 'issued', originalId: string | null = null, day = '2026-11-10') {
 const n = Math.floor(Math.random() * 1e9);
 const inserted = await w.seed(sql`INSERT INTO app.invoices (tenant_id, organization_id, kind, customer_party_id, manual_reason, original_invoice_id, note_reason, currency, subtotal, taxable_vat_amount, total, due_date)
 VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${kind}, ${w.customer}, ${originalId ? null : 'integration test'}, ${originalId}, ${originalId ? 'correction' : null}, ${currency}, ${total}, ${total}, ${total}, '2027-12-31') RETURNING id`);
 const id = inserted.rows[0]!.id as string;
 if(status === 'issued') await w.seed(sql`UPDATE app.invoices SET status='issued', number=${`INV-${randomUUID()}`}, seq=${n}, fiscal_year='2083/84', issue_date=${day}, issue_date_bs='2083-07-20', issued_at=now(), fx_rate=${currency === 'NPR' ? '1' : '133'}, fx_source=${currency === 'NPR' ? null : 'test'}, fx_date=${currency === 'NPR' ? null : day}, amount_npr=${total}::numeric * ${currency === 'NPR' ? 1 : 133}, seller_snapshot='{"legalName":"Seller"}', buyer_snapshot='{"legalName":"Buyer"}', content_hash=decode(repeat('ab',32),'hex') WHERE id=${id}`);
 return id;
}
async function payment(w: World, amount: string, verified: boolean) {
 const inserted = await w.seed(sql`INSERT INTO app.payments (tenant_id, organization_id, customer_party_id, method, currency, amount, received_on, submitted_by, channel) VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${w.customer}, 'bank_transfer', 'NPR', ${amount}, '2026-11-10', ${w.user}, 'staff') RETURNING id`);
 if(verified) await w.seed(sql`UPDATE app.payments SET status='verified', verified_by=${w.other}, verified_at=now(), fx_rate=1, fx_source='NPR', fx_date='2026-11-10', amount_npr=amount, tds_npr=0, number=${`RCPT-${randomUUID()}`}, seq=1, fiscal_year='2083/84' WHERE id=${inserted.rows[0]!.id}`);
}
it('invoiced revenue nets credit notes per month and currency', async () => {
 const w = await reportsFixture(db, pool);
 const id = await document(w, '1000.00');
 await document(w, '100.00', 'NPR', 'credit_note', 'issued', id);
 await document(w, '50.00', 'USD');
 await document(w, '800.00', 'NPR', 'tax_invoice', 'draft');
 await document(w, '800.00', 'NPR', 'proforma');
 const result = ReportResultSchema.parse(await w.service.get('invoiced_revenue', { from:'2026-11-01', to:'2026-11-30' }));
 expect(result.rows).toEqual([{month:'2026-11', currency:'NPR', count:2, amount:'900.00'}, {month:'2026-11', currency:'USD', count:1, amount:'50.00'}]);
 expect(result.series.map(s=>s.currency)).toEqual(['NPR','USD']);
 expect(result.definition).not.toBe('');
 expect((await w.service.get('invoiced_revenue', {from:'2026-11-01',to:'2026-11-30',currency:'USD'})).rows).toHaveLength(1);
 w.principal.grants.set('invoice.read','own');
 expect((await w.service.get('invoiced_revenue', {})).rows).toEqual([]);
});
it('collections count verified payments only', async () => {
 const w = await reportsFixture(db, pool);
 await payment(w, '500.00', true); await payment(w, '300.00', false);
 expect((await w.service.get('collections',{from:'2026-11-01',to:'2026-11-30'})).rows).toEqual([{month:'2026-11',currency:'NPR',count:1,amount:'500.00'}]);
 w.principal.grants.set('payment.read','own');
 expect((await w.service.get('collections',{})).rows).toEqual([]);
});
it('project status counts what the caller may read', async () => {
 const f = await createProjectsFixture({ db, ownerPool });
 await f.seedProject('active');
 await f.seedProject('active', {pm:'otherPm'});
 await f.seedProject('completed', {pm:'otherPm'});
 const service = new ReportsService(db, f.caller); new ReportsModule(service).onModuleInit();
 f.as('management');
 const all = await service.get('project_status', {});
 expect(all.rows).toEqual([{status:'Active', count:2}, {status:'Completed',count:1}]);
 expect(all.series[0]!.points[0]!.href).toBe('/projects?status=active');
 f.as('pm');
 expect((await service.get('project_status',{})).rows).toEqual([{status:'Active',count:1}]);
});
it('reports exclude other tenants and other entities', async () => {
 const a = await reportsFixture(db, pool); const b = await reportsFixture(db, pool);
 await document(a,'1000.00'); await payment(a,'500.00',true);
 for(const key of ['invoiced_revenue','collections','project_status']) expect((await b.service.get(key,{from:'2026-11-01',to:'2026-11-30'})).rows).toEqual([]);
 const id=randomUUID();
 await a.seed(sql`INSERT INTO app.organizations (id,tenant_id,organization_id,name,code,legal_name,is_default) VALUES (${id},${a.scope.tenantId},${id},${id},${id},${id},false)`);
 a.scope.organizationId=id; a.principal.organizationId=id;
 expect((await a.service.get('invoiced_revenue',{})).rows).toEqual([]);
 expect((await a.service.get('collections',{})).rows).toEqual([]);
});
