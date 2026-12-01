// Phase 5 delivery lifecycle through the real HTTP application and production workflow seed.
// The confirmed order and identity records are prerequisites, seeded in audited transactions.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  HANDOVER_CHECKLIST_ITEMS,
  CLOSURE_CHECKLIST_ITEMS,
  type ApprovalRequestDto,
  type HandoverDto,
  type ProjectDto,
  type ProjectBudgetDto,
  type MilestoneDto,
  type PmStateDto,
  type PmWorkItemDto,
  type TimesheetEntryDto,
  type ChangeRequestDto,
  type PortalChangeRequest,
  type PortalUatSession,
  type UatSessionDto,
  ChainVerifyDtoSchema,
} from '@bos/contracts';
import { createDepartment, createParty, createStaffUser, departments, userRoles } from '@bos/db';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { systemActor, withTx } from '../../src/platform/db/tx';
import { startApp, CLIENT_ID, type TestApp } from './support/app';
import {
  createIsolatedStaffOrg,
  seedApprovalsWorld,
  seedPortalLogin,
  minimalPdf,
  type Persona,
} from './support/fixtures';

const e2e = inject('e2e');
const tag = randomUUID().slice(0, 8);
const day = new Date().toISOString().slice(0, 10);
const budgetTotal = '1000123.45';
const costDelta = '98765.43';
const hourlyRate = '876.5432';
const itemName = 'SENTINEL-WI-' + tag;
const internalComment = 'SENTINEL-COMMENT-' + tag;

let t: TestApp;
let world: Awaited<ReturnType<typeof seedApprovalsWorld>>;
let scope: { tenantId: string; organizationId: string };
let filesRoot: string;
let staff: Awaited<ReturnType<typeof createIsolatedStaffOrg>>['staff'];
const people: Record<string, Persona> = {};
const tokens: Record<string, string> = {};
let customer: string;
let so: string;
let project: ProjectDto;
let budget: ProjectBudgetDto;
let milestone: MilestoneDto;
let cr: PortalChangeRequest;
let uat: PortalUatSession;
let sharedDoc: string;

const P = () => '/v1/projects/' + project.id;
const PM = () => '/v1/pm/projects/' + project.id;
const portal = () => '/v1/portal/projects/' + project.id;
const times = '/v1/timesheets';

async function call<T>(method: 'get' | 'post' | 'put' | 'patch', path: string, who: string, body?: object, status = method === 'post' ? 201 : 200): Promise<T> {
  const req = t.http()[method](path).set('authorization', tokens[who]!).set('idempotency-key', randomUUID());
  if (body) req.send(body);
  if (who === 'founder') req.set('x-bos-id-token', await t.issuer.mintIdToken({
    sub: people.founder!.sub, audience: CLIENT_ID, authTime: Math.floor(Date.now()/1000),
  }));
  const res = await req;
  expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBe(status);
  return res.body as T;
}
const get = <T>(path: string, who: string) => call<T>('get', path, who);
const post = <T>(path: string, who: string, body: object, status = 201) => call<T>('post', path, who, body, status);
const readProject = () => get<ProjectDto>(P(), 'pm');

async function approval(id: string) {
  return get<ApprovalRequestDto>('/v1/approvals/requests/' + id, 'founder');
}
async function approve(id: string, who: string, status = 200) {
  const current = await approval(id);
  return post<ApprovalRequestDto>('/v1/approvals/requests/' + id + '/actions', who, {
    action: 'approve', expectedVersion: current.version,
  }, status);
}
function tx<T>(fn: Parameters<typeof withTx<T>>[3]) {
  return withTx(drizzle({ client: world.pool }), scope, systemActor('e2e-p5-prerequisite'), fn);
}
async function upload(path: string, who: string, filename: string, extra: object = {}) {
  const pdf = minimalPdf();
  const created = await post<{ documentId: string; uploadPath: string }>(path, who, {
    filename, declaredMime: 'application/pdf', sizeBytes: pdf.length, ...extra,
  });
  const res = await t.http().put(created.uploadPath).set('authorization', tokens[who]!)
    .set('content-type', 'application/pdf').set('content-length', String(pdf.length)).send(pdf);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body).toMatchObject({ status: 'clean', scannedAt: null });
  const version = await world.pool.query('SELECT status, scan_engine FROM app.document_versions WHERE document_id=$1', [created.documentId]);
  expect(version.rows).toEqual([{ status: 'clean', scan_engine: 'none' }]);
  return created.documentId;
}

beforeAll(async () => {
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  scope = { tenantId: isolated.tenantId, organizationId: staff.organizationId };
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p5-' + tag);
  Object.assign(people, world.personas);
  const { departmentId } = await createDepartment(world.pool, { ...scope, name: 'E2E Delivery' });
  for (const [key, roles] of Object.entries({
    pm: ['pmo', 'management'], employee: ['operations_officer'], head: ['operations_officer'],
    outsider: ['operations_officer'], escalation: ['operations_head'],
  })) {
    const { userId } = await createStaffUser(world.pool, {
      ...scope, idpOrgId: staff.idpOrgId, roleKeys: roles, departmentId,
    });
    const row = (await world.pool.query<{ zitadel_user_id: string; email: string }>(
      'SELECT zitadel_user_id,email FROM app.users WHERE id=$1', [userId])).rows[0]!;
    people[key] = { userId, sub: row.zitadel_user_id, email: row.email, tokenRoles: roles, mirroredRoles: roles };
  }
  await tx(async (db) => {
    await db.update(departments).set({ headUserId: people.head!.userId }).where(eq(departments.id, departmentId));
  });
  async function seedCustomer() {
    const p = await createParty(world.pool, { tenantId: scope.tenantId, kind: 'customer' });
    await tx((db) => db.execute(sql`INSERT INTO app.customers
      (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
      VALUES (${p.partyId},${scope.tenantId},${'CUS-'+p.partyId.slice(0,8)},'Delivery Customer','delivery customer','1 Durbar Marg','Kathmandu')`));
    return p.partyId;
  }
  customer = await seedCustomer();
  const other = await seedCustomer();
  const logins = { admin: await seedPortalLogin(e2e, scope, customer), user: await seedPortalLogin(e2e, scope, customer), other: await seedPortalLogin(e2e, scope, other) };
  await tx(async (db) => {
    for (const [key, login] of Object.entries(logins)) await db.insert(userRoles).values({
      tenantId: scope.tenantId, userId: login.userId, roleKey: key === 'user' ? 'customer_user' : 'customer_admin', source: 'zitadel',
    });
  });
  const { tenantId, organizationId } = scope;
  so = await tx(async (db) => {
    const one = async (q: ReturnType<typeof sql>) => (await db.execute<{id: string}>(q)).rows[0]!.id;
    const opp = await one(sql`INSERT INTO app.opportunities (tenant_id,organization_id,number,name,customer_id)
      VALUES (${tenantId},${organizationId},${'DEAL-'+tag},'Delivery website',${customer}) RETURNING id`);
    const quote = await one(sql`INSERT INTO app.quotations (tenant_id,organization_id,number,customer_party_id,opportunity_id,owner_user_id)
      VALUES (${tenantId},${organizationId},${'QT-'+tag},${customer},${opp},${people.sales!.userId}) RETURNING id`);
    const revision = await one(sql`INSERT INTO app.quotation_versions (tenant_id,organization_id,quotation_id,revision_no,currency,issue_date,valid_until)
      VALUES (${tenantId},${organizationId},${quote},1,'NPR','2026-11-09','2026-12-09') RETURNING id`);
    const order = await one(sql`INSERT INTO app.sales_orders (tenant_id,organization_id,customer_party_id,quotation_id,quotation_version_id,currency,
      subtotal,discount_amount,taxable_amount,tax_amount,total,fx_rate,amount_npr,credit_days)
      VALUES (${tenantId},${organizationId},${customer},${quote},${revision},'NPR',1000000,0,1000000,130000,1130000,1,1130000,30) RETURNING id`);
    await db.execute(sql`INSERT INTO app.sales_order_tax_summary (tenant_id,organization_id,sales_order_id,tax_code_id,label,rate,base,tax)
      SELECT ${tenantId},${organizationId},${order},id,'VAT 13%',13,1000000,130000 FROM app.tax_codes WHERE tenant_id=${tenantId} AND code='VAT13'`);
    for (const [seq, trigger, percent, amount, status] of [[1,'advance','60','678000','billable'],[2,'milestone','20','226000','planned'],[3,'uat','20','226000','planned']] as const) {
      await db.execute(sql`INSERT INTO app.billing_schedule_lines (tenant_id,organization_id,sales_order_id,seq,label,"trigger",percent,amount,amount_npr,status)
        VALUES (${tenantId},${organizationId},${order},${seq},${trigger},${trigger},${percent},${amount},${amount},${status})`);
    }
    await db.execute(sql`UPDATE app.sales_orders SET status='confirmed',number='SO-2083/84-00001',seq=1,fiscal_year='2083/84',confirmed_at=now(),version=version+1 WHERE id=${order}`);
    return order;
  });
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p5-'));
  Object.assign(process.env, {
    DOCUMENTS_SCAN_MODE: 'off', SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p5.test>', FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: randomUUID()+randomUUID(),
    WORKSPACE_PUBLIC_URL: 'http://app.e2e.test', PORTAL_PUBLIC_URL: 'http://portal.e2e.test',
  });
  t = await startApp();
  for (const [key, p] of Object.entries(people)) tokens[key] = 'Bearer ' + await t.token(staff, { userId: p.sub, roles: p.tokenRoles });
  for (const [key, p] of Object.entries(logins)) tokens[key] = 'Bearer ' + await t.token(p, { userId: p.sub, roles: [key === 'user' ? 'customer_user' : 'customer_admin'] });
});

afterAll(async () => {
  await t?.close();
  await world?.close();
  if (filesRoot) await rm(filesRoot, { recursive: true, force: true });
});

describe('P5 projects and delivery lifecycle', () => {
  it('1. Sales hands over a confirmed order; PM returns and accepts the resubmission', async () => {
    const doc = await upload('/v1/sales-orders/'+so+'/evidence-documents', 'finance', 'Commercial terms.pdf');
    let handover = await post<HandoverDto>('/v1/handovers', 'sales', { salesOrderId: so });
    const path = '/v1/handovers/' + handover.id;
    handover = await call<HandoverDto>('put', path, 'sales', {
      expectedVersion: handover.version, proposedProjectManagerUserId: people.pm!.userId,
      checklist: HANDOVER_CHECKLIST_ITEMS.map(item => ({ item, content: 'Agreed ' + item, documentIds: item === 'commercial_terms' ? [doc] : [] })),
    });
    handover = await post<HandoverDto>(path+'/submit','sales',{expectedVersion:handover.version});
    expect(handover.status).toBe('submitted');
    handover = await post<HandoverDto>(path+'/decision','pm',{expectedVersion:handover.version,decision:'return',reason:'Confirm scope exclusions'});
    expect(handover).toMatchObject({status:'returned',returnCount:1,returnReason:'Confirm scope exclusions'});
    handover = await call<HandoverDto>('put',path,'sales',{expectedVersion:handover.version,checklist:handover.checklist.map(e=>e.item==='exclusions'?{...e,content:'Hosting excluded'}:e)});
    handover = await post<HandoverDto>(path+'/submit','sales',{expectedVersion:handover.version});
    handover = await post<HandoverDto>(path+'/decision','pm',{expectedVersion:handover.version,decision:'accept'});
    expect(handover.status).toBe('accepted');
    project = await get<ProjectDto>('/v1/projects/'+handover.projectId,'pm');
    expect(project).toMatchObject({status:'draft',salesOrderId:so,planVersion:1});
    const states = (await world.pool.query('SELECT "group",is_default FROM app.pm_states WHERE project_id=$1 ORDER BY sequence',[project.id])).rows;
    expect(states.map(r=>r.group)).toEqual(['backlog','unstarted','started','completed','cancelled']);
    expect(states.filter(r=>r.is_default)).toHaveLength(1);
  });

  it('2. PM plans, obtains Management and Founder approval, and activates', async () => {
    project = await call<ProjectDto>('patch',P()+'/plan','pm',{
      expectedVersion:project.version, scope:'Deliver website',plannedStart:day,plannedEnd:'2027-01-31',
      team:[...project.team,{userId:people.employee!.userId,projectRole:'Engineer',joinedOn:day}],
    });
    milestone = await post<MilestoneDto>(PM()+'/milestones','pm',{
      title:'Customer preview',customerVisible:true,salesOrderScheduleLineSeq:2,deliverables:[{title:'Website preview'}],
    });
    budget = await post<ProjectBudgetDto>(P()+'/budgets','pm',{
      kind:'baseline',budget:{currency:'NPR',total:budgetTotal,totalNpr:budgetTotal,lines:[{category:'labour',description:'Implementation',amount:budgetTotal,nprEquivalent:budgetTotal}]},
    });
    budget = await post<ProjectBudgetDto>('/v1/project-budgets/'+budget.id+'/submit','pm',{expectedVersion:budget.version});
    const approvalId = budget.approvalRequestId!;
    await approve(approvalId,'pm',403);
    expect((await approve(approvalId,'management')).status).toBe('pending');
    expect((await approve(approvalId,'founder')).status).toBe('approved');
    budget = await get<ProjectBudgetDto>('/v1/project-budgets/'+budget.id,'pm');
    expect(budget).toMatchObject({status:'approved',revisionNo:0,total:budgetTotal});
    project = await readProject();
    project = await post<ProjectDto>(P()+'/plan','pm',{expectedVersion:project.version});
    expect(project.status).toBe('planned');
    project = await post<ProjectDto>(P()+'/activate','pm',{expectedVersion:project.version});
    expect(project.status).toBe('active');
  });
});
