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
  type InvoiceDetail,
  type BillableTimeDto,
  type DraftFromTimeResult,
  type PortalCompanyUser,
  ChainVerifyDtoSchema,
  PortalProjectSummarySchema,
  PortalProjectMilestoneSchema,
  PortalProjectCommentSchema,
  PortalSharedDocumentSchema,
  PortalChangeRequestSchema,
  PortalUatSessionSchema,
  DocumentVersionDtoSchema,
  SignedLinkDtoSchema,
} from '@bos/contracts';
import { createDepartment, createParty, createStaffUser, departments, userRoles } from '@bos/db';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { z } from 'zod';

import { FakePortalZitadel } from '../../src/modules/portal-access/test/portal-company-users.fake';
import { ZitadelAdminClient } from '../../src/platform/users/zitadel-admin.client';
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
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
const plannedEnd = new Date(Date.parse(day + 'T00:00:00Z') + 30 * 86400000)
  .toISOString()
  .slice(0, 10);
const budgetTotal = '1000123.45';
const costDelta = '98765.43';
const hourlyRate = '876.543200';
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
let departmentId: string;
let portalLogins: Record<string, Awaited<ReturnType<typeof seedPortalLogin>>>;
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

const internalKeys =
  /"(?:cost_delta|costDelta|effort_hours_delta|effortHoursDelta|margin_impact_percent|marginImpactPercent|internal_approval_request_id|internalApprovalRequestId|internalCostImpactNpr|marginImpactPct|effortHours|budgetImpact|scopeImpact|approvalRequestId|workItems|work_items|pm_work_item_comments|workItemComments|costRates|cost_rates|costRate|frozenCostRate|computedCost|budget|budgets|budgetCostNpr|actualCostNpr|marginPct|margin)"\s*:/i;

function assertPortalBody(path: string, schema: z.ZodType, raw: unknown) {
  // Parse the raw HTTP body, not a DTO already stripped of unknown fields.
  const result = schema.safeParse(raw);
  expect(result.success, path + ' violates the strict portal response contract').toBe(true);
  const serialized = JSON.stringify(raw);
  for (const sentinel of [
    itemName,
    internalComment,
    costDelta,
    hourlyRate,
    budgetTotal,
    '1098888.88',
    '123.45',
    '12.3456',
  ])
    expect(serialized.includes(sentinel), path + ' exposes an internal sentinel').toBe(false);
  expect(internalKeys.test(serialized), path + ' exposes an internal field').toBe(false);
}

const createdUploadSchema = z.strictObject({
  documentId: z.guid(),
  versionId: z.guid(),
  uploadPath: z.string().min(1),
});
function assertPortalResponse(method: string, path: string, raw: unknown) {
  if (path === '/v1/portal/projects') {
    assertPortalBody(path, PortalProjectSummarySchema.array(), raw);
    return;
  }
  if (!path.startsWith(portal())) return;
  const suffix = path.slice(portal().length);
  const routes: [string, RegExp, z.ZodType][] = [
    ['get', /^$/, PortalProjectSummarySchema],
    ['get', /^\/milestones$/, PortalProjectMilestoneSchema.array()],
    ['get', /^\/comments$/, PortalProjectCommentSchema.array()],
    ['get', /^\/documents$/, PortalSharedDocumentSchema.array()],
    ['get', /^\/documents\/[^/]+\/link$/, SignedLinkDtoSchema.strict()],
    ['get', /^\/change-requests$/, PortalChangeRequestSchema.array()],
    ['get', /^\/change-requests\/[^/]+$/, PortalChangeRequestSchema],
    ['get', /^\/uat$/, PortalUatSessionSchema.array()],
    ['get', /^\/uat\/[^/]+$/, PortalUatSessionSchema],
    ['post', /^\/change-requests(?:\/[^/]+\/decision)?$/, PortalChangeRequestSchema],
    ['post', /^\/comments$/, PortalProjectCommentSchema],
    ['post', /^\/documents$/, PortalSharedDocumentSchema],
    ['post', /^\/files\/[^/]+\/[^/]+$/, createdUploadSchema],
    ['post', /^\/milestones\/[^/]+\/sign-off$/, PortalProjectMilestoneSchema],
    ['post', /^\/uat\/[^/]+\/observations$/, PortalUatSessionSchema.shape.observations.element],
    ['post', /^\/uat\/[^/]+\/sign-off$/, PortalUatSessionSchema],
    [
      'put',
      /^\/files\/[^/]+\/[^/]+\/[^/]+\/versions\/[^/]+\/content$/,
      DocumentVersionDtoSchema.strict(),
    ],
  ];
  const schema = routes.find(([verb, pattern]) => verb === method && pattern.test(suffix))?.[2];
  if (!schema) throw new Error('Missing portal response contract for ' + method + ' ' + path);
  assertPortalBody(path, schema, raw);
}

async function call<T>(
  method: 'get' | 'post' | 'put' | 'patch',
  path: string,
  who: string,
  body?: object,
  status = method === 'post' ? 201 : 200,
  expectedPortalRecord?: object,
): Promise<T> {
  const http = t.http();
  const req = http[method](path)
    .set('authorization', tokens[who]!)
    .set('idempotency-key', randomUUID());
  if (body) req.send(body);
  if (who === 'founder')
    req.set(
      'x-bos-id-token',
      await t.issuer.mintIdToken({
        sub: people.founder!.sub,
        audience: CLIENT_ID,
        authTime: Math.floor(Date.now() / 1000),
      }),
    );
  const res = await req;
  expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBe(status);
  if (res.status < 300 && path.startsWith('/v1/portal/projects')) {
    if (expectedPortalRecord) {
      if (Array.isArray(expectedPortalRecord)) {
        expect(res.body).toEqual(
          expect.arrayContaining(
            expectedPortalRecord.map((entry): unknown => expect.objectContaining(entry)),
          ),
        );
      } else {
        expect(res.body).toMatchObject(expectedPortalRecord);
      }
    }
    assertPortalResponse(method, path, res.body);
  }
  return res.body as T;
}
const get = <T>(path: string, who: string) => call<T>('get', path, who);
const post = <T>(path: string, who: string, body: object, status = 201) =>
  call<T>('post', path, who, body, status);
const readProject = () => get<ProjectDto>(P(), 'pm');

async function approval(id: string) {
  return get<ApprovalRequestDto>('/v1/approvals/requests/' + id, 'founder');
}
async function approve(id: string, who: string, status = 200) {
  const current = await approval(id);
  return post<ApprovalRequestDto>(
    '/v1/approvals/requests/' + id + '/actions',
    who,
    {
      action: 'approve',
      expectedVersion: current.version,
    },
    status,
  );
}
function tx<T>(fn: Parameters<typeof withTx<T>>[3]) {
  return withTx(drizzle({ client: world.pool }), scope, systemActor('e2e-p5-prerequisite'), fn);
}
async function deliveryState() {
  const tables = [
    'projects',
    'project_change_requests',
    'project_portal_comments',
    'project_shared_documents',
    'documents',
    'document_versions',
    'project_milestones',
    'uat_sessions',
    'uat_observations',
    'billing_schedule_lines',
  ];
  return Promise.all(
    tables.map(
      async (table) =>
        (
          await world.pool.query<Record<string, unknown>>(
            'SELECT * FROM app.' + table + ' WHERE tenant_id=$1 ORDER BY id',
            [scope.tenantId],
          )
        ).rows,
    ),
  );
}
async function foreignMutation(path: string, body: object) {
  const before = await deliveryState();
  await post(path, 'other', body, 404);
  expect(await deliveryState(), 'foreign mutation changed delivery state: ' + path).toEqual(before);
}

async function upload(
  path: string,
  who: string,
  filename: string,
  owner?: { ownerType: string; ownerId: string },
) {
  const pdf = minimalPdf();
  const body = { ...owner, filename, declaredMime: 'application/pdf', sizeBytes: pdf.length };
  const isPortal = path.startsWith('/v1/portal/projects/');
  if (isPortal) await foreignMutation(path, body);
  const created = await post<{ documentId: string; uploadPath: string }>(path, who, body);
  if (isPortal) {
    const before = await deliveryState();
    const refused = await t
      .http()
      .put(created.uploadPath)
      .set('authorization', tokens.other!)
      .set('content-type', 'application/pdf')
      .set('content-length', String(pdf.length))
      .send(pdf);
    expect(refused.status).toBe(404);
    expect(await deliveryState()).toEqual(before);
  }
  const res = await t
    .http()
    .put(created.uploadPath)
    .set('authorization', tokens[who]!)
    .set('content-type', 'application/pdf')
    .set('content-length', String(pdf.length))
    .send(pdf);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  if (isPortal) assertPortalResponse('put', created.uploadPath, res.body);
  expect(res.body).toMatchObject({ status: 'clean', scannedAt: null });
  const version = await world.pool.query(
    'SELECT status, scan_engine FROM app.document_versions WHERE document_id=$1',
    [created.documentId],
  );
  expect(version.rows).toEqual([{ status: 'clean', scan_engine: 'none' }]);
  return created.documentId;
}

beforeAll(async () => {
  const isolated = await createIsolatedStaffOrg(e2e);
  staff = isolated.staff;
  scope = { tenantId: isolated.tenantId, organizationId: staff.organizationId };
  world = await seedApprovalsWorld({ ...e2e, ...isolated }, 'e2e-p5-' + tag);
  Object.assign(people, world.personas);
  departmentId = (await createDepartment(world.pool, { ...scope, name: 'E2E Delivery' }))
    .departmentId;
  for (const [key, roles] of Object.entries({
    pm: ['pmo', 'management'],
    employee: ['operations_officer'],
    head: ['operations_officer'],
    outsider: ['operations_officer'],
    escalation: ['operations_head'],
  })) {
    const { userId } = await createStaffUser(world.pool, {
      ...scope,
      idpOrgId: staff.idpOrgId,
      roleKeys: roles,
      departmentId,
    });
    const row = (
      await world.pool.query<{ zitadel_user_id: string; email: string }>(
        'SELECT zitadel_user_id,email FROM app.users WHERE id=$1',
        [userId],
      )
    ).rows[0]!;
    people[key] = {
      userId,
      sub: row.zitadel_user_id,
      email: row.email,
      tokenRoles: roles,
      mirroredRoles: roles,
    };
  }
  await tx(async (db) => {
    await db
      .update(departments)
      .set({ headUserId: people.head!.userId })
      .where(eq(departments.id, departmentId));
  });
  let seededCustomers = 0;
  async function seedCustomer() {
    const p = await createParty(world.pool, { tenantId: scope.tenantId, kind: 'customer' });
    seededCustomers += 1;
    await tx(async (db) => {
      await db.execute(
        sql`UPDATE app.parties
          SET legal_name = 'Delivery Customer', address_line = '1 Durbar Marg',
              address_city = 'Kathmandu', pan_vat_no = ${`90000000${seededCustomers}`}
          WHERE tenant_id = ${scope.tenantId} AND id = ${p.partyId}`,
      );
      await db.execute(
        sql`INSERT INTO app.customers (id, tenant_id) VALUES (${p.partyId}, ${scope.tenantId})`,
      );
    });
    return p.partyId;
  }
  customer = await seedCustomer();
  const other = await seedCustomer();
  const logins = (portalLogins = {
    admin: await seedPortalLogin(e2e, scope, customer),
    user: await seedPortalLogin(e2e, scope, customer),
    other: await seedPortalLogin(e2e, scope, other),
  });
  await tx(async (db) => {
    for (const [key, login] of Object.entries(logins))
      await db.insert(userRoles).values({
        tenantId: scope.tenantId,
        userId: login.userId,
        roleKey: key === 'user' ? 'customer_user' : 'customer_admin',
        source: 'zitadel',
      });
  });
  const { tenantId, organizationId } = scope;
  so = await tx(async (db) => {
    const one = async (q: ReturnType<typeof sql>) =>
      (await db.execute<{ id: string }>(q)).rows[0]!.id;
    const opp =
      await one(sql`INSERT INTO app.opportunities (tenant_id,organization_id,number,name,customer_id)
      VALUES (${tenantId},${organizationId},${'DEAL-' + tag},'Delivery website',${customer}) RETURNING id`);
    const quote =
      await one(sql`INSERT INTO app.quotations (tenant_id,organization_id,number,customer_party_id,opportunity_id,owner_user_id)
      VALUES (${tenantId},${organizationId},${'QT-' + tag},${customer},${opp},${people.sales!.userId}) RETURNING id`);
    const revision =
      await one(sql`INSERT INTO app.quotation_versions (tenant_id,organization_id,quotation_id,revision_no,currency,issue_date,valid_until)
      VALUES (${tenantId},${organizationId},${quote},1,'NPR','2026-11-09','2026-12-09') RETURNING id`);
    const order =
      await one(sql`INSERT INTO app.sales_orders (tenant_id,organization_id,customer_party_id,quotation_id,quotation_version_id,currency,
      subtotal,discount_amount,taxable_amount,tax_amount,total,fx_rate,amount_npr,credit_days)
      VALUES (${tenantId},${organizationId},${customer},${quote},${revision},'NPR',1000000,0,1000000,130000,1130000,1,1130000,30) RETURNING id`);
    await db.execute(sql`INSERT INTO app.sales_order_tax_summary (tenant_id,organization_id,sales_order_id,tax_code_id,label,rate,base,tax)
      SELECT ${tenantId},${organizationId},${order},id,'VAT 13%',13,1000000,130000 FROM app.tax_codes WHERE tenant_id=${tenantId} AND code='VAT13'`);
    for (const [seq, trigger, percent, amount, status] of [
      [1, 'advance', '60', '678000', 'billable'],
      [2, 'milestone', '20', '226000', 'planned'],
      [3, 'uat', '20', '226000', 'planned'],
    ] as const) {
      await db.execute(sql`INSERT INTO app.billing_schedule_lines (tenant_id,organization_id,sales_order_id,seq,label,"trigger",percent,amount,amount_npr,status)
        VALUES (${tenantId},${organizationId},${order},${seq},${trigger},${trigger},${percent},${amount},${amount},${status})`);
    }
    await db.execute(
      sql`UPDATE app.sales_orders SET status='confirmed',number='SO-2083/84-00001',seq=1,fiscal_year='2083/84',confirmed_at=now(),version=version+1 WHERE id=${order}`,
    );
    return order;
  });
  filesRoot = await mkdtemp(join(tmpdir(), 'bos-e2e-p5-'));
  Object.assign(process.env, {
    DOCUMENTS_SCAN_MODE: 'off',
    SMTP_URL: e2e.mailpitSmtpUrl,
    MAIL_FROM: 'Business OS e2e <noreply@e2e-p5.test>',
    FILES_ROOT: filesRoot,
    DOCS_LINK_SECRET: randomUUID() + randomUUID(),
    WORKSPACE_PUBLIC_URL: 'http://app.e2e.test',
    PORTAL_PUBLIC_URL: 'http://portal.e2e.test',
  });
  t = await startApp();
  for (const [key, p] of Object.entries(people))
    tokens[key] = 'Bearer ' + (await t.token(staff, { userId: p.sub, roles: p.tokenRoles }));
  for (const [key, p] of Object.entries(logins))
    tokens[key] =
      'Bearer ' +
      (await t.token(p, {
        userId: p.sub,
        roles: [key === 'user' ? 'customer_user' : 'customer_admin'],
      }));
});

afterAll(async () => {
  await t?.close();
  await world?.close();
  if (filesRoot) await rm(filesRoot, { recursive: true, force: true });
});

describe('P5 projects and delivery lifecycle', () => {
  it('1. Sales hands over a confirmed order; PM returns and accepts the resubmission', async () => {
    const doc = await upload(
      '/v1/sales-orders/' + so + '/evidence-documents',
      'finance',
      'Commercial terms.pdf',
    );
    let handover = await post<HandoverDto>('/v1/handovers', 'sales', { salesOrderId: so });
    const path = '/v1/handovers/' + handover.id;
    handover = await call<HandoverDto>('put', path, 'sales', {
      expectedVersion: handover.version,
      proposedProjectManagerUserId: people.pm!.userId,
      checklist: HANDOVER_CHECKLIST_ITEMS.map((item) => ({
        item,
        content: 'Agreed ' + item,
        documentIds: item === 'commercial_terms' ? [doc] : [],
      })),
    });
    handover = await post<HandoverDto>(path + '/submit', 'sales', {
      expectedVersion: handover.version,
    });
    expect(handover.status).toBe('submitted');
    handover = await post<HandoverDto>(path + '/decision', 'pm', {
      expectedVersion: handover.version,
      decision: 'return',
      reason: 'Confirm scope exclusions',
    });
    expect(handover).toMatchObject({
      status: 'returned',
      returnCount: 1,
      returnReason: 'Confirm scope exclusions',
    });
    handover = await call<HandoverDto>('put', path, 'sales', {
      expectedVersion: handover.version,
      checklist: handover.checklist.map((e) =>
        e.item === 'exclusions' ? { ...e, content: 'Hosting excluded' } : e,
      ),
    });
    handover = await post<HandoverDto>(path + '/submit', 'sales', {
      expectedVersion: handover.version,
    });
    handover = await post<HandoverDto>(path + '/decision', 'pm', {
      expectedVersion: handover.version,
      decision: 'accept',
    });
    expect(handover.status).toBe('accepted');
    project = await get<ProjectDto>('/v1/projects/' + handover.projectId, 'pm');
    expect(project).toMatchObject({ status: 'draft', salesOrderId: so, planVersion: 1 });
    const states = (
      await world.pool.query<{ group: string; is_default: boolean }>(
        'SELECT "group",is_default FROM app.pm_states WHERE project_id=$1 ORDER BY sequence',
        [project.id],
      )
    ).rows;
    expect(states.map((r) => r.group)).toEqual([
      'backlog',
      'unstarted',
      'started',
      'completed',
      'cancelled',
    ]);
    expect(states.filter((r) => r.is_default)).toHaveLength(1);
  });

  it('2. PM plans, obtains Management and Founder approval, and activates', async () => {
    project = await call<ProjectDto>('patch', P() + '/plan', 'pm', {
      expectedVersion: project.version,
      scope: 'Deliver website',
      plannedStart: day,
      plannedEnd,
      team: [
        ...project.team,
        { userId: people.employee!.userId, projectRole: 'Engineer', joinedOn: day },
      ],
    });
    milestone = await post<MilestoneDto>(PM() + '/milestones', 'pm', {
      title: 'Customer preview',
      customerVisible: true,
      salesOrderScheduleLineSeq: 2,
      deliverables: [{ title: 'Website preview' }],
    });
    budget = await post<ProjectBudgetDto>(P() + '/budgets', 'pm', {
      kind: 'baseline',
      budget: {
        currency: 'NPR',
        total: budgetTotal,
        totalNpr: budgetTotal,
        lines: [
          {
            category: 'labour',
            description: 'Implementation',
            amount: budgetTotal,
            nprEquivalent: budgetTotal,
          },
        ],
      },
    });
    budget = await post<ProjectBudgetDto>('/v1/project-budgets/' + budget.id + '/submit', 'pm', {
      expectedVersion: budget.version,
    });
    const approvalId = budget.approvalRequestId!;
    expect(await approve(approvalId, 'pm', 403)).toMatchObject({
      error: { reason: 'separation_of_duties' },
    });
    expect((await approve(approvalId, 'management')).status).toBe('pending');
    expect((await approve(approvalId, 'founder')).status).toBe('approved');
    budget = await get<ProjectBudgetDto>('/v1/project-budgets/' + budget.id, 'pm');
    expect(budget).toMatchObject({ status: 'approved', revisionNo: 0, total: budgetTotal });
    project = await readProject();
    project = await post<ProjectDto>(P() + '/plan', 'pm', { expectedVersion: project.version });
    expect(project.status).toBe('planned');
    project = await post<ProjectDto>(P() + '/activate', 'pm', { expectedVersion: project.version });
    expect(project.status).toBe('active');
  });

  it('3. PM assigns work; employee progresses it and records time with two approvals', async () => {
    const path = PM() + '/work-items';
    let item = await post<PmWorkItemDto>(path, 'pm', { name: itemName });
    await post(
      path + '/' + item.id + '/assign',
      'pm',
      { expectedVersion: item.version, assigneeUserIds: [people.outsider!.userId] },
      422,
    );
    await post(path, 'outsider', { name: 'Unassigned work' }, 403);
    // Operations Head holds both grants tenant-wide: can create work items without being the
    // project's PM, while reassigning an existing item remains PM-only (checked below).
    expect(
      (
        await world.pool.query(
          "SELECT permission FROM app.role_permissions WHERE tenant_id=$1 AND role_key='operations_head' AND permission IN ('pm.work_item.write','pm.work_item.assign') ORDER BY permission",
          [scope.tenantId],
        )
      ).rows,
    ).toEqual([{ permission: 'pm.work_item.assign' }, { permission: 'pm.work_item.write' }]);
    const opsItem = await post<PmWorkItemDto>(
      path,
      'escalation',
      { name: 'Created by Operations Head' },
      201,
    );
    expect(opsItem.name).toBe('Created by Operations Head');
    await post(
      path + '/' + item.id + '/assign',
      'outsider',
      { expectedVersion: item.version, assigneeUserIds: [people.outsider!.userId] },
      403,
    );
    item = await post<PmWorkItemDto>(
      path + '/' + item.id + '/assign',
      'pm',
      { expectedVersion: item.version, assigneeUserIds: [people.employee!.userId] },
      200,
    );
    expect(item.assigneeUserIds).toEqual([people.employee!.userId]);
    const storedAssignees = async () =>
      (
        await world.pool.query<{ user_id: string }>(
          'SELECT user_id FROM app.pm_work_item_assignees WHERE work_item_id=$1 ORDER BY user_id',
          [item.id],
        )
      ).rows;
    expect(await storedAssignees()).toEqual([{ user_id: people.employee!.userId }]);
    expect(
      await post(
        path + '/' + item.id + '/assign',
        'escalation',
        {
          expectedVersion: item.version,
          assigneeUserIds: [people.pm!.userId],
        },
        403,
      ),
    ).toMatchObject({ error: { code: 'forbidden', reason: 'pm_only' } });
    expect(await storedAssignees()).toEqual([{ user_id: people.employee!.userId }]);
    expect(await get<PmWorkItemDto>(path + '/' + item.id, 'pm')).toMatchObject({
      version: item.version,
      assigneeUserIds: item.assigneeUserIds,
    });
    const states = await get<PmStateDto[]>(PM() + '/states', 'employee');
    const started = states.find((s) => s.group === 'started')!;
    item = await post<PmWorkItemDto>(
      path + '/' + item.id + '/progress',
      'employee',
      { expectedVersion: item.version, stateId: started.id, comment: internalComment },
      200,
    );
    expect(item.stateId).toBe(started.id);
    const unstarted = states.find((s) => s.group === 'unstarted')!;
    const move = {
      expectedVersion: item.version,
      stateId: unstarted.id,
      sortOrder: item.sortOrder + 100,
    };
    const storedPosition = async () =>
      (
        await world.pool.query<{ state_id: string; sort_order: number }>(
          'SELECT state_id,sort_order FROM app.pm_work_items WHERE id=$1',
          [item.id],
        )
      ).rows;
    // D3: a team member moves their Kanban card; the PM can move it too.
    item = await post<PmWorkItemDto>(path + '/' + item.id + '/move', 'employee', move, 200);
    expect(item).toMatchObject({ stateId: move.stateId, sortOrder: move.sortOrder });
    expect(await storedPosition()).toEqual([
      { state_id: move.stateId, sort_order: move.sortOrder },
    ]);
    const reorder = { expectedVersion: item.version, sortOrder: item.sortOrder + 100 };
    item = await post<PmWorkItemDto>(path + '/' + item.id + '/move', 'pm', reorder, 200);
    expect(await storedPosition()).toEqual([
      { state_id: move.stateId, sort_order: reorder.sortOrder },
    ]);
    expect(JSON.stringify(await get(path + '/' + item.id + '/comments', 'employee'))).toContain(
      internalComment,
    );
    await post(times + '/cost-rates', 'finance', {
      userId: people.employee!.userId,
      effectiveFrom: day,
      currency: 'NPR',
      hourlyRate,
    });
    const entry = (unit: string, quantity: string) =>
      post<TimesheetEntryDto>(times + '/entries', 'employee', {
        projectId: project.id,
        workItemId: item.id,
        workDate: day,
        unit,
        quantity,
        billable: true,
        description: 'Implementation',
      });
    const half = await entry('half_day', '1');
    const hours = await entry('hours', '2.50');
    expect(half.hours).toBe('4.00');
    expect(hours.hours).toBe('2.50');
    async function assertStoredTime(entry: TimesheetEntryDto, status: string, rate: string | null) {
      expect(await get<TimesheetEntryDto>(times + '/entries/' + entry.id, 'finance')).toMatchObject(
        {
          status,
          frozenCostRate: rate,
          approvalRequestId: entry.approvalRequestId,
        },
      );
      expect(
        (
          await world.pool.query(
            'SELECT status,frozen_cost_rate,approval_request_id FROM app.timesheet_entries WHERE id=$1',
            [entry.id],
          )
        ).rows,
      ).toEqual([{ status, frozen_cost_rate: rate, approval_request_id: entry.approvalRequestId }]);
    }
    for (const original of [half, hours]) {
      await assertStoredTime(original, 'draft', null);
    }
    const submitted = await post<TimesheetEntryDto[]>(
      times + '/entries/submit',
      'employee',
      {
        entries: [half, hours].map((e) => ({ id: e.id, expectedVersion: e.version })),
      },
      200,
    );
    expect(submitted.map((e) => e.id).sort()).toEqual([half.id, hours.id].sort());
    const requests = submitted.map((e) => e.approvalRequestId);
    expect(requests).toEqual([expect.any(String), expect.any(String)]);
    expect(new Set(requests).size).toBe(2);
    for (const original of [half, hours]) {
      await assertStoredTime(
        submitted.find((e) => e.id === original.id)!,
        'submitted',
        null,
      );
    }
    async function decide(id: string, who: string) {
      const req = await approval(id);
      const result = await post<{ results: { outcome: string }[] }>(
        times + '/decisions',
        who,
        {
          decision: 'approve',
          items: [{ approvalRequestId: id, expectedVersion: req.version }],
        },
        200,
      );
      expect(result.results).toEqual([expect.objectContaining({ outcome: 'done' })]);
    }
    for (const e of submitted) await decide(e.approvalRequestId!, 'head');
    for (const original of [half, hours]) {
      await assertStoredTime(
        submitted.find((e) => e.id === original.id)!,
        'line_manager_approved',
        null,
      );
    }
    for (const e of submitted) await decide(e.approvalRequestId!, 'pm');
    for (const original of [half, hours]) {
      const e = submitted.find((e) => e.id === original.id)!;
      await assertStoredTime(e, 'approved', hourlyRate);
      const own = await get<TimesheetEntryDto>(times + '/entries/' + e.id, 'employee');
      expect(own.status).toBe('approved');
      expect(own).not.toHaveProperty('frozenCostRate');
      expect(own).not.toHaveProperty('computedCost');
    }
    await call('get', times + '/cost-rates', 'employee', undefined, 403);
    // The PM is temporarily both line manager and PM, so the second stage must escalate.
    await tx((db) =>
      db
        .update(departments)
        .set({ headUserId: people.pm!.userId })
        .where(eq(departments.id, departmentId)),
    );
    try {
      const collision = await entry('hours', '1');
      const [pending] = await post<TimesheetEntryDto[]>(
        times + '/entries/submit',
        'employee',
        {
          entries: [{ id: collision.id, expectedVersion: collision.version }],
        },
        200,
      );
      await decide(pending!.approvalRequestId!, 'pm');
      await decide(pending!.approvalRequestId!, 'escalation');
      const stored = await world.pool.query(
        'SELECT status,line_manager_approved_by,approved_by FROM app.timesheet_entries WHERE id=$1',
        [collision.id],
      );
      expect(stored.rows).toEqual([
        {
          status: 'approved',
          line_manager_approved_by: people.pm!.userId,
          approved_by: people.escalation!.userId,
        },
      ]);
    } finally {
      await tx((db) =>
        db
          .update(departments)
          .set({ headUserId: people.head!.userId })
          .where(eq(departments.id, departmentId)),
      );
    }
  });

  it('4. Customer raises CR; approvals and application amend the order and create a budget revision', async () => {
    const submission = {
      title: 'Additional reporting',
      description: 'Add a dashboard',
      reason: 'Business requirement',
    };
    await foreignMutation(portal() + '/change-requests', submission);
    cr = await post<PortalChangeRequest>(portal() + '/change-requests', 'user', submission);
    const path = '/v1/change-requests/' + cr.id;
    let assessed = await post<ChangeRequestDto>(path + '/assess', 'pm', {
      expectedVersion: cr.version,
      scopeImpact: 'New dashboard',
      effortHours: '123.45',
      timelineImpactDays: 2,
      budgetImpact: 'Additional labour',
      pricing: 'priced',
      currency: 'NPR',
      amount: '150000.00',
      nprEquivalent: '150000.00',
      internalCostImpactNpr: costDelta,
      marginImpactPct: '12.3456',
    });
    // Margin is derived from the supplied NPR price and cost: (150000 - 98765.43) / 150000 * 100.
    expect(assessed).toMatchObject({
      requiresSignedAddendum: true,
      internalCostImpactNpr: costDelta,
      marginImpactPct: '34.1564',
    });
    await post(path + '/submit', 'pm', { expectedVersion: assessed.version }, 422);
    const addendum = await upload(
      portal() + '/files/change_request/' + cr.id,
      'admin',
      'Signed addendum.pdf',
    );
    assessed = await post<ChangeRequestDto>(path + '/submit', 'pm', {
      expectedVersion: assessed.version,
      signedAddendumDocumentId: addendum,
    });
    expect(assessed.status).toBe('pending_internal_approval');
    expect((await approve(assessed.approvalRequestId!, 'finance')).status).toBe('pending');
    expect((await approve(assessed.approvalRequestId!, 'management')).status).toBe('approved');
    cr = await get<PortalChangeRequest>(portal() + '/change-requests/' + cr.id, 'admin');
    expect(cr.status).toBe('awaiting_your_approval');
    const amendmentState = async () => ({
      order: (await world.pool.query('SELECT total FROM app.sales_orders WHERE id=$1', [so])).rows,
      schedule: (
        await world.pool.query(
          'SELECT * FROM app.billing_schedule_lines WHERE sales_order_id=$1 ORDER BY seq',
          [so],
        )
      ).rows,
      budgets: (
        await world.pool.query(
          'SELECT * FROM app.project_budgets WHERE project_id=$1 ORDER BY revision_no',
          [project.id],
        )
      ).rows,
      plan: (
        await world.pool.query('SELECT plan_version FROM app.projects WHERE id=$1', [project.id])
      ).rows,
    });
    const prior = await amendmentState();
    expect(prior.order).toEqual([{ total: '1130000.00' }]);
    expect(prior.schedule).toHaveLength(3);
    expect(prior.budgets).toHaveLength(1);
    expect(prior.plan).toEqual([{ plan_version: 1 }]);
    await post(path + '/apply', 'finance', { expectedVersion: cr.version }, 409);
    expect(await amendmentState()).toEqual(prior);
    // An explicit null drops the signed addendum, so the approval is refused.
    await post(
      portal() + '/change-requests/' + cr.id + '/decision',
      'admin',
      { expectedVersion: cr.version, decision: 'approve', signedAddendumDocumentId: null },
      422,
    );
    const approval = {
      expectedVersion: cr.version,
      decision: 'approve',
      signedAddendumDocumentId: addendum,
    };
    await foreignMutation(portal() + '/change-requests/' + cr.id + '/decision', approval);
    cr = await post<PortalChangeRequest>(
      portal() + '/change-requests/' + cr.id + '/decision',
      'admin',
      approval,
    );
    expect(cr.status).toBe('approved');
    const before = await readProject();
    const applied = await post<ChangeRequestDto>(path + '/apply', 'finance', {
      expectedVersion: cr.version,
    });
    expect(applied.status).toBe('applied');
    project = await readProject();
    expect(project.planVersion).toBe(before.planVersion + 1);
    expect(
      (await world.pool.query('SELECT plan_version FROM app.projects WHERE id=$1', [project.id]))
        .rows,
    ).toEqual([{ plan_version: before.planVersion + 1 }]);
    const order = await world.pool.query<{ total: string }>(
      'SELECT total FROM app.sales_orders WHERE id=$1',
      [so],
    );
    expect(order.rows[0]!.total).toBe('1299500.00');
    const schedule = await world.pool.query<{ seq: number; amount: string }>(
      'SELECT seq,amount FROM app.billing_schedule_lines WHERE sales_order_id=$1 ORDER BY seq',
      [so],
    );
    expect(schedule.rows).toEqual([
      { seq: 1, amount: '678000.00' },
      { seq: 2, amount: '226000.00' },
      { seq: 3, amount: '226000.00' },
      { seq: 4, amount: '169500.00' },
    ]);
    expect(schedule.rows.reduce((total, l) => total + Math.round(Number(l.amount) * 100), 0)).toBe(
      Math.round(Number(order.rows[0]!.total) * 100),
    );
    const revisions = await world.pool.query(
      'SELECT revision_no,status,total_npr_equiv FROM app.project_budgets WHERE project_id=$1 ORDER BY revision_no',
      [project.id],
    );
    expect(revisions.rows).toEqual([
      { revision_no: 0, status: 'approved', total_npr_equiv: budgetTotal },
      { revision_no: 1, status: 'pending_approval', total_npr_equiv: '1098888.88' },
    ]);
  });

  it('5. Customer uploads milestone evidence and signs off; Finance drafts the schedule invoice', async () => {
    sharedDoc = await upload(
      portal() + '/files/project_shared_document/' + project.id,
      'admin',
      'Milestone acceptance.pdf',
    );
    const evidence = { documentId: sharedDoc, kind: 'acceptance_evidence' };
    await foreignMutation(portal() + '/documents', evidence);
    await post(portal() + '/documents', 'admin', evidence);
    const comment = { body: 'Preview reviewed by the customer' };
    await foreignMutation(portal() + '/comments', comment);
    await post(portal() + '/comments', 'user', comment);
    expect(await get(portal() + '/comments', 'admin')).toContainEqual(
      expect.objectContaining({ body: 'Preview reviewed by the customer' }),
    );
    const pending = (
      await world.pool.query<{ id: string; status: string }>(
        'SELECT id,status FROM app.billing_schedule_lines WHERE sales_order_id=$1 AND seq=2',
        [so],
      )
    ).rows[0]!;
    expect(pending.status).toBe('planned');
    await post('/v1/invoices/from-schedule', 'finance', { scheduleLineId: pending.id }, 409);
    milestone = await call<MilestoneDto>('patch', PM() + '/milestones/' + milestone.id, 'pm', {
      expectedVersion: milestone.version,
      status: 'delivered',
    });
    await foreignMutation(portal() + '/milestones/' + milestone.id + '/sign-off', {
      signoffDocumentId: sharedDoc,
    });
    const signed = await post<MilestoneDto>(
      portal() + '/milestones/' + milestone.id + '/sign-off',
      'admin',
      { signoffDocumentId: sharedDoc },
    );
    expect(signed.status).toBe('accepted');
    const line = (
      await world.pool.query<{ id: string; status: string; billable_evidence_document_id: string }>(
        'SELECT id,status,billable_evidence_document_id FROM app.billing_schedule_lines WHERE sales_order_id=$1 AND seq=2',
        [so],
      )
    ).rows[0]!;
    expect(line).toMatchObject({ status: 'billable', billable_evidence_document_id: sharedDoc });
    const invoice = await post<InvoiceDetail>('/v1/invoices/from-schedule', 'finance', {
      scheduleLineId: line.id,
    });
    expect(invoice.invoice).toMatchObject({
      status: 'draft',
      totals: { total: '226000.00' },
      scheduleLineId: line.id,
    });
    const drafted = await world.pool.query(
      'SELECT status,invoice_id FROM app.billing_schedule_lines WHERE id=$1',
      [line.id],
    );
    expect(drafted.rows).toEqual([{ status: 'drafted', invoice_id: invoice.invoice.id }]);
  });

  it('6-7. UAT stale decision and missing evidence are refused; Critical blocks completion and billing until waived', async () => {
    project = await readProject();
    project = await post<ProjectDto>(P() + '/uat', 'pm', { expectedVersion: project.version });
    const uatMilestone = await post<MilestoneDto>(PM() + '/milestones', 'pm', {
      title: 'Final acceptance',
      customerVisible: true,
      salesOrderScheduleLineSeq: 3,
    });
    const fileName = 'UAT test plan.pdf';
    const packageFile = await upload('/v1/documents', 'pm', fileName, {
      ownerType: 'project_shared_document',
      ownerId: project.id,
    });
    const session = await post<UatSessionDto>('/v1/uat-sessions', 'pm', {
      projectId: project.id,
      milestoneId: uatMilestone.id,
      title: 'Acceptance testing',
      documentIds: [packageFile],
      testCases: [{ title: 'Verify reporting' }],
    });
    const sessionsPath = portal() + '/uat';
    const linkPath = portal() + '/documents/' + packageFile + '/link';
    expect(await get<PortalUatSession[]>(sessionsPath, 'admin')).toEqual([]);
    await call('get', linkPath, 'admin', undefined, 404);
    await post('/v1/uat-sessions/' + session.id + '/send', 'pm', {
      expectedVersion: session.version,
    });
    const path = portal() + '/uat/' + session.id;
    uat = await get<PortalUatSession>(path, 'admin');
    const files = [{ documentId: packageFile, fileName, scanned: false }];
    expect(uat.documents).toEqual(files);
    const listed = await get<PortalUatSession[]>(sessionsPath, 'admin');
    expect(listed.map((s) => ({ id: s.id, documents: s.documents }))).toEqual([
      { id: session.id, documents: files },
    ]);
    const link = await get<{ url: string }>(linkPath, 'admin');
    const download = await t.http().get(link.url);
    expect(download.status).toBe(200);
    expect(download.body).toEqual(minimalPdf());
    await call('get', path, 'other', undefined, 404);
    await call('get', linkPath, 'other', undefined, 404);
    const stale = uat.version;
    const observation = { severity: 'critical', description: 'Critical reporting issue' };
    await foreignMutation(path + '/observations', observation);
    const observed = await post<{ id: string }>(path + '/observations', 'user', observation);
    uat = await get<PortalUatSession>(path, 'admin');
    expect(uat.version).toBe(stale + 1);
    await post(
      path + '/sign-off',
      'admin',
      { expectedVersion: stale, decision: 'accept_with_observations' },
      409,
    );
    await post(
      path + '/sign-off',
      'admin',
      { expectedVersion: uat.version, decision: 'accept_with_observations' },
      422,
    );
    const signed = await upload(
      portal() + '/files/uat_package/' + session.id,
      'admin',
      'UAT signed acceptance.pdf',
    );
    const decision = {
      expectedVersion: uat.version,
      decision: 'accept_with_observations',
      signedDocumentId: signed,
    };
    await foreignMutation(path + '/sign-off', decision);
    uat = await post<PortalUatSession>(path + '/sign-off', 'admin', decision);
    expect(uat.status).toBe('accepted_with_observations');
    const line = (
      await world.pool.query<{ id: string; status: string }>(
        'SELECT id,status FROM app.billing_schedule_lines WHERE sales_order_id=$1 AND seq=3',
        [so],
      )
    ).rows[0]!;
    expect(line.status).toBe('planned');
    await post('/v1/invoices/from-schedule', 'finance', { scheduleLineId: line.id }, 409);
    for (const item of CLOSURE_CHECKLIST_ITEMS) {
      project = await readProject();
      await post(
        P() + '/closure-items',
        'pm',
        { expectedVersion: project.version, item },
        item === 'uat_signed_off' ? 409 : 201,
      );
    }
    project = await readProject();
    await post(P() + '/complete', 'pm', { expectedVersion: project.version }, 409);
    const waiver = await post<{ approvalRequestId: string; amountNpr: string }>(
      '/v1/uat-sessions/' + session.id + '/waivers',
      'pm',
      {
        expectedVersion: uat.version,
        observationIds: [observed.id],
        reason: 'Customer accepted a documented workaround',
      },
    );
    // The confirmed order established the project's NPR 1,130,000 contract value;
    // D-P5-12 routes on that value, not the NPR 226,000 UAT billing line.
    expect(waiver.amountNpr).toBe('1130000.00');
    expect(project.contractValueNpr).toBe(waiver.amountNpr);
    expect(Number(waiver.amountNpr)).toBeGreaterThan(1000000);
    expect((await approve(waiver.approvalRequestId, 'management')).status).toBe('pending');
    expect(
      (
        await world.pool.query('SELECT status FROM app.billing_schedule_lines WHERE id=$1', [
          line.id,
        ])
      ).rows,
    ).toEqual([{ status: 'planned' }]);
    await post('/v1/invoices/from-schedule', 'finance', { scheduleLineId: line.id }, 409);
    project = await readProject();
    expect(project.closure.find((c) => c.item === 'uat_signed_off')).toMatchObject({
      state: 'open',
      waiverApprovalRequestId: null,
    });
    await post(P() + '/complete', 'pm', { expectedVersion: project.version }, 409);
    expect((await approve(waiver.approvalRequestId, 'founder')).status).toBe('approved');
    project = await readProject();
    expect(project.closure.every((c) => c.state === 'done' || c.state === 'waived')).toBe(true);
    expect(project.closure.find((c) => c.item === 'uat_signed_off')).toMatchObject({
      state: 'waived',
      waiverApprovalRequestId: waiver.approvalRequestId,
    });
    expect(
      (
        await world.pool.query('SELECT status FROM app.billing_schedule_lines WHERE id=$1', [
          line.id,
        ])
      ).rows,
    ).toEqual([{ status: 'billable' }]);
    const invoice = await post<InvoiceDetail>('/v1/invoices/from-schedule', 'finance', {
      scheduleLineId: line.id,
    });
    expect(invoice.invoice).toMatchObject({
      status: 'draft',
      totals: { total: '226000.00' },
      scheduleLineId: line.id,
    });
    project = await post<ProjectDto>(P() + '/complete', 'pm', { expectedVersion: project.version });
    expect(project.status).toBe('completed');
  });

  it('8. Both portal roles receive only strict customer DTOs; another customer cannot read the project', async () => {
    const records = [
      { path: '/v1/portal/projects', expected: [{ id: project.id }] },
      { path: portal(), expected: { id: project.id } },
      {
        path: portal() + '/milestones',
        expected: [
          {
            id: milestone.id,
            deliverables: expect.arrayContaining([
              expect.objectContaining({ title: 'Website preview' }),
            ]) as unknown,
          },
        ],
      },
      { path: portal() + '/comments', expected: [{ body: 'Preview reviewed by the customer' }] },
      { path: portal() + '/documents', expected: [{ documentId: sharedDoc }] },
      {
        path: portal() + '/documents/' + sharedDoc + '/link',
        expected: { url: expect.any(String) as unknown, expiresAt: expect.any(String) as unknown },
      },
      { path: portal() + '/change-requests', expected: [{ id: cr.id }] },
      { path: portal() + '/change-requests/' + cr.id, expected: { id: cr.id } },
      { path: portal() + '/uat', expected: [{ id: uat.id }] },
      {
        path: portal() + '/uat/' + uat.id,
        expected: {
          id: uat.id,
          testCases: [{ title: 'Verify reporting' }],
          observations: [{ description: 'Critical reporting issue' }],
        },
      },
    ];
    for (const { path, expected } of records) {
      for (const who of ['admin', 'user']) {
        await call('get', path, who, undefined, 200, expected);
      }
      if (path === '/v1/portal/projects') {
        expect(await get(path, 'other')).not.toContainEqual(
          expect.objectContaining({ id: project.id }),
        );
      } else await call('get', path, 'other', undefined, 404);
    }
  });

  it('9. Company admin invites and manages colleagues; regular user lacks management and comment grants are enforced', async () => {
    const fake = new FakePortalZitadel();
    for (const [key, login] of Object.entries(portalLogins)) {
      const row = (
        await world.pool.query<{ email: string; display_name: string }>(
          'SELECT email,display_name FROM app.users WHERE id=$1',
          [login.userId],
        )
      ).rows[0]!;
      fake.users.set(login.sub, {
        id: login.sub,
        orgId: login.zitadelOrgId,
        email: row.email,
        displayName: row.display_name,
        status: 'active',
        createdAt: null,
      });
      fake.grants.set(login.sub, [key === 'user' ? 'customer_user' : 'customer_admin']);
    }
    const idp = t.app.get(ZitadelAdminClient);
    const spies = [
      vi.spyOn(idp, 'getUser').mockImplementation(fake.getUser.bind(fake)),
      vi.spyOn(idp, 'listGrants').mockImplementation(fake.listGrants.bind(fake)),
      vi
        .spyOn(idp, 'ensureOrgLoginPolicy')
        .mockImplementation(fake.ensureOrgLoginPolicy.bind(fake)),
      vi.spyOn(idp, 'ensureProjectGrant').mockImplementation(fake.ensureProjectGrant.bind(fake)),
      vi.spyOn(idp, 'findHumanByUsername').mockImplementation(fake.findHumanByUsername.bind(fake)),
      vi.spyOn(idp, 'createHuman').mockImplementation(fake.createHuman.bind(fake)),
      vi
        .spyOn(idp, 'setGrants')
        .mockImplementation((id, org, roles) => fake.setGrants(id, org, [...roles])),
      vi.spyOn(idp, 'sendInviteCode').mockImplementation(fake.sendInviteCode.bind(fake)),
      vi.spyOn(idp, 'deactivateUser').mockImplementation(fake.deactivateUser.bind(fake)),
      vi.spyOn(idp, 'reactivateUser').mockImplementation(fake.reactivateUser.bind(fake)),
      vi.spyOn(idp, 'hasSignInMethod').mockImplementation(fake.hasSignInMethod.bind(fake)),
    ];
    const path = '/v1/portal/users';
    const input = {
      givenName: 'Delivery',
      familyName: 'Colleague',
      email: 'invite-' + tag + '@example.test',
      role: 'customer_user',
    };
    try {
      await call('get', path, 'user', undefined, 403);
      await post(path, 'user', input, 403);
      const colleague = await post<PortalCompanyUser>(path, 'admin', input);
      expect(colleague).toMatchObject({
        status: 'invited',
        role: 'customer_user',
        email: input.email,
      });
      expect(fake.invites).toHaveLength(1);
      // The invitee accepts their invitation before their status can change: the first sign-in opens the row.
      const remote = fake.users.get(fake.invites[0]!)!;
      remote.status = 'active';
      fake.enrolled.add(remote.id);
      await tx((db) =>
        db.execute(sql`UPDATE app.users SET status='active' WHERE id=${colleague.id}`),
      );
      await call('patch', path + '/' + colleague.id, 'user', { status: 'disabled' }, 403);
      expect(
        await call('patch', path + '/' + colleague.id, 'admin', { status: 'disabled' }),
      ).toMatchObject({ status: 'disabled' });
      expect(
        await call('patch', path + '/' + colleague.id, 'admin', { status: 'active' }),
      ).toMatchObject({ status: 'active' });
      expect(await get<PortalCompanyUser[]>(path, 'admin')).toContainEqual(
        expect.objectContaining({ id: colleague.id, status: 'active' }),
      );
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    const removed = await tx(async (db) => {
      const result = await db.execute<{ id: string; scope: string; seeded: boolean }>(
        sql`DELETE FROM app.role_permissions WHERE tenant_id=${scope.tenantId} AND role_key='customer_user' AND permission='portal.project.comment' RETURNING id,scope,seeded`,
      );
      await db.execute(
        sql`UPDATE app.authz_versions SET version=version+1 WHERE tenant_id=${scope.tenantId}`,
      );
      return result.rows[0]!;
    });
    try {
      await get(portal(), 'user');
      expect(
        await post(portal() + '/comments', 'user', { body: 'Only project read granted' }, 403),
      ).toMatchObject({ error: { code: 'forbidden' } });
    } finally {
      await tx(async (db) => {
        await db.execute(
          sql`INSERT INTO app.role_permissions(id,tenant_id,role_key,permission,scope,seeded) VALUES (${removed.id},${scope.tenantId},'customer_user','portal.project.comment',${removed.scope},${removed.seeded})`,
        );
        await db.execute(
          sql`UPDATE app.authz_versions SET version=version+1 WHERE tenant_id=${scope.tenantId}`,
        );
      });
    }
  });

  it('11. Finance drafts a T&M invoice from approved time; the same hours cannot be billed again', async () => {
    const { tenantId, organizationId } = scope;
    const person = people.employee!.userId;
    const tmProjectId = randomUUID();
    const tmOrder = await tx(async (db) => {
      const one = async (q: ReturnType<typeof sql>) =>
        (await db.execute<{ id: string }>(q)).rows[0]!.id;
      const opp = await one(
        sql`INSERT INTO app.opportunities (tenant_id,organization_id,number,name,customer_id) VALUES (${tenantId},${organizationId},${'DEAL-TM-' + tag},'Time and materials',${customer}) RETURNING id`,
      );
      const quote = await one(
        sql`INSERT INTO app.quotations (tenant_id,organization_id,number,customer_party_id,opportunity_id,owner_user_id) VALUES (${tenantId},${organizationId},${'QT-TM-' + tag},${customer},${opp},${people.sales!.userId}) RETURNING id`,
      );
      const revision = await one(
        sql`INSERT INTO app.quotation_versions (tenant_id,organization_id,quotation_id,revision_no,currency,issue_date,valid_until,billing_mode) VALUES (${tenantId},${organizationId},${quote},1,'NPR',${day},${plannedEnd},'time_material') RETURNING id`,
      );
      const order = await one(
        sql`INSERT INTO app.sales_orders (tenant_id,organization_id,customer_party_id,quotation_id,quotation_version_id,currency,subtotal,discount_amount,taxable_amount,tax_amount,total,fx_rate,amount_npr,credit_days,billing_mode) VALUES (${tenantId},${organizationId},${customer},${quote},${revision},'NPR',100000,0,100000,13000,113000,1,113000,30,'time_material') RETURNING id`,
      );
      await db.execute(
        sql`INSERT INTO app.sales_order_tax_summary (tenant_id,organization_id,sales_order_id,tax_code_id,label,rate,base,tax) SELECT ${tenantId},${organizationId},${order},id,'VAT 13%',13,100000,13000 FROM app.tax_codes WHERE tenant_id=${tenantId} AND code='VAT13'`,
      );
      await db.execute(
        sql`INSERT INTO app.billing_schedule_lines (tenant_id,organization_id,sales_order_id,seq,label,"trigger",amount,amount_npr,status) VALUES (${tenantId},${organizationId},${order},1,'Unbilled time budget','time',113000,113000,'planned')`,
      );
      await db.execute(
        sql`UPDATE app.sales_orders SET status='confirmed',number='SO-2083/84-00002',seq=2,fiscal_year='2083/84',confirmed_at=now(),version=version+1 WHERE id=${order}`,
      );
      await db.execute(
        sql`INSERT INTO app.projects (id,tenant_id,organization_id,code,name,origin,type,customer_party_id,project_manager_user_id,manual_reason,sales_order_id) VALUES (${tmProjectId},${tenantId},${organizationId},${'PRJ-TM-' + tag},'Time and materials','manual','software',${customer},${people.pm!.userId},'Separate test fixture',${order})`,
      );
      await db.execute(
        sql`INSERT INTO app.project_team_members (tenant_id,organization_id,project_id,user_id,project_role) VALUES (${tenantId},${organizationId},${tmProjectId},${person},'Engineer')`,
      );
      await db.execute(
        sql`INSERT INTO app.project_billing_rates (tenant_id,organization_id,project_id,user_id,currency,hourly_rate,effective_from,created_by) VALUES (${tenantId},${organizationId},${tmProjectId},${person},'NPR',1500,${day},${people.sales!.userId})`,
      );
      // The P5 flow already proved the real approvals in step 3. Copy the resulting frozen cost values into two
      // independent entries on the T&M order, following the same status transitions, so the original schedule stays intact.
      const approved = (
        await db.execute<{ id: string }>(
          sql`SELECT id FROM app.timesheet_entries WHERE tenant_id=${tenantId} AND organization_id=${organizationId} AND project_id=${project.id} AND status='approved' AND user_id=${person} ORDER BY id LIMIT 2`,
        )
      ).rows;
      expect(approved).toHaveLength(2);
      for (const old of approved) {
        const id = await one(
          sql`INSERT INTO app.timesheet_entries (tenant_id,organization_id,user_id,project_id,work_date,unit,quantity,workday_hours,hours,billable,description) SELECT tenant_id,organization_id,user_id,${tmProjectId},work_date,unit,quantity,workday_hours,hours,billable,description FROM app.timesheet_entries WHERE id=${old.id} RETURNING id`,
        );
        await db.execute(
          sql`UPDATE app.timesheet_entries SET status='submitted',submitted_at=now() WHERE id=${id}`,
        );
        await db.execute(
          sql`UPDATE app.timesheet_entries SET status='line_manager_approved',line_manager_approved_at=now(),line_manager_approved_by=${people.head!.userId} WHERE id=${id}`,
        );
        await db.execute(
          sql`UPDATE app.timesheet_entries e SET status='approved',approved_at=now(),approved_by=${people.pm!.userId},cost_rate_id=old.cost_rate_id,cost_currency=old.cost_currency,frozen_cost_rate=old.frozen_cost_rate,computed_cost=old.computed_cost,frozen_billable_rate=old.frozen_billable_rate,computed_billable_amount=old.computed_billable_amount FROM app.timesheet_entries old WHERE e.id=${id} AND old.id=${old.id}`,
        );
      }
      return order;
    });
    const read = `/v1/projects/${tmProjectId}/billable-time?to=${day}`;
    expect(
      (await get<BillableTimeDto>(read, 'finance')).groups.flatMap((group) => group.entries),
    ).toHaveLength(2);
    const body = { salesOrderId: tmOrder, periodEnd: day, excludedEntryIds: [] };
    const draft = await post<DraftFromTimeResult>('/v1/invoices/drafts/from-time', 'finance', body);
    expect(
      (await get<InvoiceDetail>(`/v1/invoices/${draft.invoiceId}`, 'finance')).invoice.status,
    ).toBe('draft');
    expect(await post('/v1/invoices/drafts/from-time', 'finance', body, 409)).toMatchObject({
      error: { code: 'no_billable_time' },
    });
    expect((await get<BillableTimeDto>(read, 'finance')).groups).toEqual([]);
  });

  it('10. Audit chain verifies after the lifecycle', async () => {
    const month = new Date().toISOString().slice(0, 7);
    const chain = ChainVerifyDtoSchema.parse(
      await get('/v1/audit/verify?month=' + month, 'finance'),
    );
    expect(chain).toMatchObject({ tenantId: scope.tenantId, month, ok: true, firstBadSeq: null });
    expect(chain.rows).toBeGreaterThan(0);
  });
});
