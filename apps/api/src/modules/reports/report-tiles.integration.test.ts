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

import { ReportTileDtoSchema } from '@bos/contracts';
import { PIPELINE_REPORT } from './definitions/pipeline';
import { kathmanduDay } from '../receivables/receivables.rules';
async function deal(w: Awaited<ReturnType<typeof reportsFixture>>, owner: string, value: string) {
 await w.seed(sql`INSERT INTO app.opportunities (tenant_id,organization_id,number,name,customer_id,owner_user_id,stage,value,currency) VALUES (${w.scope.tenantId},${w.scope.organizationId},${`D-${randomUUID()}`},'Deal',${w.customer},${owner},'qualified',${value},'NPR')`);
}
it('a founder sees six tiles', async () => {
 const w=await reportsFixture(db,pool);
 w.service.registerReport({...PIPELINE_REPORT,key:'approval_aging'});
 const tiles=ReportTileDtoSchema.array().parse(await w.service.listTiles());
 expect(tiles.map(t=>t.key)).toEqual(['open_pipeline','invoiced_this_month','collected_this_month','overdue_receivables','approvals_waiting','active_projects']);
 for(const t of tiles) expect(t.values).toEqual([{currency:null,value:'0'}]);
});
it('a salesperson sees the pipeline tile with their own deals only', async () => {
 const w=await reportsFixture(db,pool);
 await deal(w,w.user,'1000.00'); await deal(w,w.other,'2000.00');
 w.as('sales');
 expect((await w.service.listTiles()).map(t=>({key:t.key,values:t.values}))).toEqual([{key:'open_pipeline',values:[{currency:'NPR',value:'1000.00'}]}]);
});
it('tiles follow the reports a role holds', async () => {
 const w=await reportsFixture(db,pool); w.as('finance');
 const tiles=await w.service.listTiles(); const keys=w.service.list().map(i=>i.key);
 for(const t of tiles) expect(keys).toContain(t.reportKey);
 expect(tiles.map(t=>t.key)).not.toContain('open_pipeline');
 w.as('founder'); expect((await w.service.listTiles()).map(t=>t.key)).not.toContain('approvals_waiting');
 w.principal.status='inactive'; expect(await w.service.listTiles()).toEqual([]);
});
it('overdue receivables use document date when no due date exists and keep currencies apart', async () => {
 const w=await reportsFixture(db,pool);
 const today=kathmanduDay(new Date());
 for(const [currency,amount,due] of [['NPR','30.00',null],['USD','4.00',null],['NPR','90.00',today]] as const) {
 await w.seed(sql`INSERT INTO app.open_items (tenant_id,organization_id,side,direction,customer_party_id,source_type,source_id,currency,amount,amount_npr,fx_rate,fx_source,fx_date,document_date,due_date) VALUES (${w.scope.tenantId},${w.scope.organizationId},'receivable','debit',${w.customer},'tax_invoice',${randomUUID()},${currency},${amount},${amount},1,${currency === 'NPR' ? null : 'test'},${currency === 'NPR' ? null : '2020-01-01'},'2020-01-01',${due})`);
 }
 const tile=(await w.service.listTiles()).find(t=>t.key==='overdue_receivables');
 expect(tile!.values).toEqual([{currency:'NPR',value:'30.00'},{currency:'USD',value:'4.00'}]);
 const foreign=await reportsFixture(db,pool);
 expect((await foreign.service.listTiles()).find(t=>t.key==='overdue_receivables')!.values).toEqual([{currency:null,value:'0'}]);
});
it('tile registration rejects invalid and duplicate keys', async () => {
 const w=await reportsFixture(db,pool);
 const tile={key:'Bad',label:'Bad',reportKey:'pipeline',order:1,value:async()=>[]};
 expect(()=>w.service.registerTile(tile)).toThrow('not snake_case');
 expect(()=>w.service.registerTile({...tile,key:'open_pipeline'})).toThrow('registered twice');
});
