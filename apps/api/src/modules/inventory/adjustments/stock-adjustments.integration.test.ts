// Integration tests of the stock adjustments service (P7 unit S32), against the real database.
import { randomUUID } from 'node:crypto';

import { type ApprovalRequestDto, type StockAdjustmentView } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { ConflictException, HttpException } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import {
  drizzleStockAdjustmentHeadLoader,
  StockAdjustmentOwnerPolicy,
  stockAdjustmentRef,
} from './stock-adjustment-owner.policy';
import {
  closeStockAdjustmentsFixture,
  createStockAdjustmentsFixture,
  type StockAdjustmentsFixture,
} from './test/stock-adjustments.fixture';

let f: StockAdjustmentsFixture;

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as {
        code?: string;
        message?: string;
        reason?: string;
      };
      return {
        status: error.getStatus(),
        code: body.code,
        message: body.message ?? '',
        reason: body.reason,
      };
    }
    return { message: error instanceof Error ? error.message : String(error) };
  }
  throw new Error('expected a failure');
}

async function rows<T extends Record<string, unknown>>(query: SQL): Promise<T[]> {
  return f.run(async (tx) => (await tx.execute(query)).rows as T[]);
}

async function count(query: SQL): Promise<number> {
  const [row] = await rows<{ n: number }>(query);
  return Number(row?.n ?? 0);
}

async function auditCount(query: string, params: unknown[]): Promise<number> {
  const result = await f.ownerPool.query<{ n?: number }>(query, params);
  return Number(result.rows[0]?.n ?? 0);
}

async function cleanDraft(overrides: Parameters<StockAdjustmentsFixture['createBody']>[0] = {}) {
  const draft = await f.service.create(f.createBody(overrides), randomUUID());
  await f.file(draft.id, 'clean');
  return draft;
}

async function submit(id: string) {
  return f.service.submit(id, { expectedVersion: undefined } as never, randomUUID());
}

async function requestsOf(view: StockAdjustmentView): Promise<ApprovalRequestDto> {
  if (view.approvalRequestId === null) throw new Error('no request');
  return f.approvals.get(view.approvalRequestId);
}

beforeAll(async () => {
  f = await createStockAdjustmentsFixture();
}, 240_000);

afterAll(async () => {
  if (f) await closeStockAdjustmentsFixture(f);
});

beforeEach(() => {
  f.as('accountant');
  f.useScope(f.scopeA);
  f.posting.events.length = 0;
  f.posting.failNext = null;
});

describe('stock adjustments integration', () => {
  it('A1 creates a draft with line values and refuses a service item', async () => {
    const found = await f.service.create(
      f.createBody({
        reasonCode: 'found',
        lines: [
          {
            itemId: f.items.cab,
            locationId: f.main.locationId,
            quantityDelta: '2',
            unitValueNpr: '120.00',
          },
        ],
      }),
      randomUUID(),
    );
    expect(found).toMatchObject({ status: 'draft', number: null, totalValueNpr: '240.00' });
    expect(found.lines[0]).toMatchObject({ quantityDelta: '2.0000', valueNpr: '240.00' });

    const damage = await f.service.create(
      f.createBody({
        reasonCode: 'damage',
        lines: [
          {
            itemId: f.items.cab,
            locationId: f.main.locationId,
            quantityDelta: '-1',
          },
        ],
      }),
      randomUUID(),
    );
    expect(damage.totalValueNpr).toBe('100.00');
    expect(damage.lines[0]?.valueNpr).toBe('-100.00');

    expect(
      await failure(
        f.service.create(
          f.createBody({
            lines: [
              {
                itemId: f.items.sup,
                locationId: f.main.locationId,
                quantityDelta: '1',
                unitValueNpr: '10.00',
              },
            ],
          }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'item_not_stock' });
  });

  it('A2 refuses a stale version and an edit after submit', async () => {
    const draft = await cleanDraft();
    expect(
      await failure(f.service.update(draft.id, { expectedVersion: 7 }, randomUUID())),
    ).toMatchObject({ status: 409, code: 'conflict' });

    await submit(draft.id);
    expect(
      await failure(f.service.update(draft.id, { expectedVersion: draft.version }, randomUUID())),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });
  });

  it('A3 links and removes files only while draft', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    const other = await f.file(randomUUID(), 'clean');
    expect(
      await failure(f.service.linkFile(draft.id, { documentId: other }, randomUUID())),
    ).toMatchObject({ status: 404, message: 'File not found on this adjustment' });

    const own = await f.file(draft.id, 'clean');
    const linked = await f.service.linkFile(draft.id, { documentId: own }, randomUUID());
    expect(linked.files.map((x) => x.documentId)).toContain(own);

    await f.service.removeFile(draft.id, own, randomUUID());
    expect((await f.service.get(draft.id)).files.map((x) => x.documentId)).not.toContain(own);

    const file2 = await f.file(draft.id, 'clean');
    await submit(draft.id);
    expect(await failure(f.service.removeFile(draft.id, file2, randomUUID()))).toMatchObject({
      status: 409,
      code: 'invalid_transition',
    });
  });

  it('A4 submit needs a clean file', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    expect(await failure(submit(draft.id))).toMatchObject({
      status: 422,
      code: 'evidence_required',
      message: 'Add at least one file before you submit.',
    });

    await f.file(draft.id, 'awaiting_content');
    expect(await failure(submit(draft.id))).toMatchObject({
      status: 422,
      code: 'evidence_required',
      message: 'Wait until every file has been checked, then submit.',
    });
  });

  it('A5 submit refuses an infected file', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    await f.file(draft.id, 'infected');
    expect(await failure(submit(draft.id))).toMatchObject({
      status: 409,
      code: 'document_infected',
    });
  });

  it('A6 submit without a published workflow answers 409', async () => {
    f.useScope(f.scopeB);
    const draft = await f.service.create(
      f.createBody({
        warehouseId: f.warehouseBId,
        lines: [
          {
            itemId: f.items.cab,
            locationId: f.mainB.locationId,
            quantityDelta: '1',
            unitValueNpr: '10.00',
          },
        ],
      }),
      randomUUID(),
    );
    await f.file(draft.id, 'clean');
    expect(await failure(submit(draft.id))).toMatchObject({
      status: 409,
      code: 'approval_workflow_missing',
    });
  });

  it('A7 submit refuses a future date', async () => {
    const tomorrow = kathmanduDateString(new Date(Date.now() + 26 * 60 * 60 * 1000));
    const draft = await cleanDraft({ occurredOn: tomorrow });
    expect(await failure(submit(draft.id))).toMatchObject({
      status: 422,
      code: 'stock_date_in_future',
    });
  });

  it('A8 submit numbers the adjustment and opens the request', async () => {
    const draft = await cleanDraft();
    const submitted = await submit(draft.id);
    expect(submitted.status).toBe('pending_approval');
    expect(submitted.number).toMatch(/^ADJ/);
    expect(submitted.approvalRequestId).not.toBeNull();
    expect(submitted.occurredOn).toBe(f.date());

    await requestsOf(submitted);
    const [request] = await rows<{ facts: Record<string, unknown> }>(sql`
      SELECT facts FROM app.approval_requests
      WHERE tenant_id = ${f.scopeA.tenantId} AND id = ${submitted.approvalRequestId}`);
    expect(request!.facts).toMatchObject({
      totalValueNpr: '240.00',
      needsManagement: true,
      reasonCode: 'found',
      source: 'manual',
    });
    expect(await count(sqlMovements(draft.id))).toBe(0);
  });

  it('A9 the requester cannot approve', async () => {
    f.approverRoles.finance = [f.users.finance, f.users.accountant];
    try {
      const draft = await cleanDraft();
      const submitted = await submit(draft.id);
      expect(await failure(f.act(submitted.id, 'approve'))).toMatchObject({
        status: 403,
        reason: 'separation_of_duties',
      });
    } finally {
      f.approverRoles.finance = [f.users.finance];
    }
  });

  it('A10 approval by Finance then Management posts movements, the posting event and the domain event', async () => {
    const draft = await cleanDraft({
      reasonCode: 'count_variance',
      lines: [
        {
          itemId: f.items.cab,
          locationId: f.main.locationId,
          quantityDelta: '2',
          unitValueNpr: '120.00',
        },
        { itemId: f.items.cab, locationId: f.main.locationId, quantityDelta: '-1' },
      ],
    });
    const submitted = await submit(draft.id);
    f.as('finance');
    const afterFinance = await f.act(submitted.id, 'approve');
    expect(afterFinance).toMatchObject({ status: 'pending' });
    expect((await f.service.get(draft.id)).status).toBe('pending_approval');

    f.as('management');
    await f.act(submitted.id, 'approve');
    const approved = await f.service.get(draft.id);
    expect(approved.status).toBe('approved');
    expect(approved.decidedAt).not.toBeNull();

    const movements = await rows<{
      movement_type: string;
      quantity: string;
      value_npr: string;
    }>(sqlMovements(draft.id));
    expect(movements).toHaveLength(2);
    expect(movements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ movement_type: 'adjustment_in', quantity: '2.0000' }),
        expect.objectContaining({ movement_type: 'adjustment_out', quantity: '-1.0000' }),
      ]),
    );

    expect(f.posting.events).toHaveLength(1);
    const components = f.posting.events[0]!.components;
    expect(components).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'gain', amount: '240.00' }),
        expect.objectContaining({ key: 'loss', amount: '100.00' }),
      ]),
    );
    expect(
      await count(sql`SELECT count(*)::int AS n FROM app.domain_events
        WHERE tenant_id = ${f.scopeA.tenantId} AND entity_id = ${draft.id} AND type = 'stock.adjusted'`),
    ).toBe(1);
    expect(
      await auditCount(
        "SELECT count(*)::int AS n FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = 'inventory.adjustment.approved'",
        [f.scopeA.tenantId, draft.id],
      ),
    ).toBe(1);
  });

  it('A11 return posts nothing and a resubmit keeps the number', async () => {
    const draft = await cleanDraft();
    const submitted = await submit(draft.id);
    const number = submitted.number;
    f.as('finance');
    await f.act(draft.id, 'return');

    const returned = await f.service.get(draft.id);
    expect(returned.status).toBe('draft');
    expect(await count(sqlMovements(draft.id))).toBe(0);
    expect(f.posting.events).toHaveLength(0);

    f.as('accountant');
    const resubmitted = await submit(draft.id);
    expect(resubmitted.number).toBe(number);
    expect(resubmitted.approvalRequestId).not.toBe(submitted.approvalRequestId);
  });

  it('A12 rejection posts nothing', async () => {
    const draft = await cleanDraft();
    await submit(draft.id);
    f.as('finance');
    await f.act(draft.id, 'reject');
    const rejected = await f.service.get(draft.id);
    expect(rejected.status).toBe('rejected');
    expect(rejected.decidedAt).not.toBeNull();
    expect(await count(sqlMovements(draft.id))).toBe(0);
    expect(f.posting.events).toHaveLength(0);
  });

  it('A13 Management is added above the limit and while no limit is set', async () => {
    await f.setLimit('100000');
    try {
      const above = await cleanDraft({
        lines: [
          {
            itemId: f.items.cab,
            locationId: f.main.locationId,
            quantityDelta: '1',
            unitValueNpr: '100000.01',
          },
        ],
      });
      const submittedAbove = await submit(above.id);
      expect((await requestsOf(submittedAbove)).steps.map((s) => s.roleKey)).toEqual([
        'finance',
        'management',
      ]);

      const at = await cleanDraft({
        lines: [
          {
            itemId: f.items.cab,
            locationId: f.main.locationId,
            quantityDelta: '1',
            unitValueNpr: '100000.00',
          },
        ],
      });
      const submittedAt = await submit(at.id);
      expect((await requestsOf(submittedAt)).steps.map((s) => s.roleKey)).toEqual(['finance']);
    } finally {
      await f.setLimit(null);
    }

    const small = await cleanDraft({
      lines: [
        {
          itemId: f.items.cab,
          locationId: f.main.locationId,
          quantityDelta: '1',
          unitValueNpr: '5.00',
        },
      ],
    });
    const submittedSmall = await submit(small.id);
    expect((await requestsOf(submittedSmall)).steps.map((s) => s.roleKey)).toEqual([
      'finance',
      'management',
    ]);
  });

  it('A14 an opening balance creates serial units and posts the opening components', async () => {
    const draft = await cleanDraft({
      reasonCode: 'opening_balance',
      lines: [
        {
          itemId: f.items.phn,
          locationId: f.main.locationId,
          quantityDelta: '2',
          unitValueNpr: '700.00',
          openingCase: 'billed_expensed',
          expenseAccountId: f.expenseAccountId,
          serialNos: ['N-1', 'N-2'],
        },
      ],
    });
    await submit(draft.id);
    f.as('finance');
    await f.act(draft.id, 'approve');
    f.as('management');
    await f.act(draft.id, 'approve');

    const serials = await rows<{ serial_no: string; status: string; cost_npr: string }>(sql`
      SELECT serial_no, status, cost_npr FROM app.stock_serials
      WHERE tenant_id = ${f.scopeA.tenantId} AND serial_no IN ('N-1', 'N-2')
      ORDER BY serial_no`);
    expect(serials).toEqual([
      expect.objectContaining({ serial_no: 'N-1', status: 'in_stock', cost_npr: '700.00' }),
      expect.objectContaining({ serial_no: 'N-2', status: 'in_stock', cost_npr: '700.00' }),
    ]);
    expect(
      await count(sql`SELECT count(*)::int AS n FROM app.stock_adjustment_serials s
        JOIN app.stock_adjustment_lines l ON l.id = s.stock_adjustment_line_id
        WHERE l.stock_adjustment_id = ${draft.id} AND s.serial_id IS NOT NULL`),
    ).toBe(2);

    const components = f.posting.events[0]!.components;
    expect(components).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'opening_from_expense', amount: '1400.00' }),
        expect.objectContaining({ key: 'opening_expense_credit', amount: '1400.00' }),
      ]),
    );
  });

  it('A15 a landed cost line changes value, not quantity', async () => {
    const before = await f.run((tx) =>
      f.ledger.coverage(tx, f.scopeA, [f.items.cab]).then((c) => c[0]!),
    );
    const draft = await cleanDraft({
      reasonCode: 'landed_cost',
      lines: [{ itemId: f.items.cab, quantityDelta: '0', valueNpr: '50.00' }],
    });
    await submit(draft.id);
    f.as('finance');
    await f.act(draft.id, 'approve');
    f.as('management');
    await f.act(draft.id, 'approve');

    const movements = await rows<{ movement_type: string; quantity: string; value_npr: string }>(
      sqlMovements(draft.id),
    );
    expect(movements).toEqual([
      expect.objectContaining({
        movement_type: 'revaluation',
        quantity: '0.0000',
        value_npr: '50.00',
      }),
    ]);
    const after = await f.run((tx) =>
      f.ledger.coverage(tx, f.scopeA, [f.items.cab]).then((c) => c[0]!),
    );
    expect(after.onHand).toBe(before.onHand);
    expect(after.poolValueNpr).toBe((Number(before.poolValueNpr) + 50).toFixed(2));
    expect(f.posting.events[0]!.components).toEqual([
      expect.objectContaining({ key: 'landed_cost', amount: '50.00' }),
    ]);
  });

  it('A16 legacy serials flag duplicates and units already in stock', async () => {
    await f.seedLegacyReceipt([['L-1'], ['l-1'], ['P-1']]);
    const page = await f.service.listLegacySerials({ limit: 100, offset: 0 });
    const byNo = (no: string) => page.rows.filter((r) => r.serialNo === no);
    for (const row of byNo('L-1')) expect(row.duplicate).toBe(true);
    for (const row of byNo('l-1')) expect(row.duplicate).toBe(true);
    expect(byNo('P-1')[0]).toMatchObject({ duplicate: false, inRegister: true });
  });

  it("A17 createFromSource submits and runs the source's decided handler after the movements", async () => {
    const seen: { status: string; movements: number }[] = [];
    f.service.registerDecidedHandler('count', async (tx, _scope, adjustment) => {
      const result = await tx.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM app.stock_movements
        WHERE source_type = 'stock_adjustment' AND source_id = ${adjustment.id}`);
      seen.push({
        status: adjustment.status,
        movements: Number(result.rows[0]?.n ?? 0),
      });
    });
    const evidence = await f.file(randomUUID(), 'clean');
    const sourceId = randomUUID();
    const { id } = await f.run((tx) =>
      f.service.createFromSource(tx, f.scopeA, f.actor(), {
        source: 'count',
        sourceId,
        reasonCode: 'found',
        warehouseId: f.warehouseId,
        note: null,
        occurredOn: null,
        evidenceDocumentIds: [evidence],
        sodUserIds: [],
        lines: [
          {
            itemId: f.items.cab,
            locationId: f.main.locationId,
            quantityDelta: '1',
            unitValueNpr: '10.00',
          },
        ],
        submit: true,
      }),
    );
    f.as('finance');
    await f.act(id, 'approve');
    f.as('management');
    await f.act(id, 'approve');

    expect(seen).toEqual([{ status: 'approved', movements: 1 }]);
    expect(() => f.service.registerDecidedHandler('count', vi.fn())).toThrow(
      'a decided handler for count is already registered',
    );
  });

  it('A18 a closed period rolls the whole decision back', async () => {
    const draft = await cleanDraft();
    await submit(draft.id);
    f.as('finance');
    await f.act(draft.id, 'approve');
    f.as('management');
    f.posting.failNext = new ConflictException({ code: 'PERIOD_CLOSED', message: 'Closed' });
    expect(await failure(f.act(draft.id, 'approve'))).toMatchObject({ status: 409 });
    f.posting.failNext = null;
    expect((await f.service.get(draft.id)).status).toBe('pending_approval');
    expect(await count(sqlMovements(draft.id))).toBe(0);
    expect(
      await count(sql`SELECT count(*)::int AS n FROM app.domain_events
        WHERE tenant_id = ${f.scopeA.tenantId} AND entity_id = ${draft.id}`),
    ).toBe(0);
  });

  it('A19 a decrease above available stock is refused at approval', async () => {
    const draft = await cleanDraft({
      reasonCode: 'damage',
      lines: [{ itemId: f.items.cab, locationId: f.main.locationId, quantityDelta: '-1000' }],
    });
    await submit(draft.id);
    f.as('finance');
    await f.act(draft.id, 'approve');
    f.as('management');
    expect(await failure(f.act(draft.id, 'approve'))).toMatchObject({
      status: 409,
      code: 'stock_insufficient',
    });
    expect((await f.service.get(draft.id)).status).toBe('pending_approval');
    expect(await count(sqlMovements(draft.id))).toBe(0);
  });

  it('A20 discard ends a draft', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    const discarded = await f.service.discard(
      draft.id,
      { expectedVersion: draft.version },
      randomUUID(),
    );
    expect(discarded.status).toBe('discarded');
    expect(
      await auditCount(
        "SELECT count(*)::int AS n FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 AND action = 'inventory.adjustment.discarded'",
        [f.scopeA.tenantId, draft.id],
      ),
    ).toBe(1);
    expect(
      await failure(
        f.service.discard(draft.id, { expectedVersion: discarded.version }, randomUUID()),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });
  });

  it("A21 discard runs the source's decided handler as rejected", async () => {
    const seen: { status: string; outcome: string }[] = [];
    f.service.registerDecidedHandler('return', async (tx, _scope, adjustment) => {
      const result = await tx.execute(
        sql`SELECT status FROM app.stock_adjustments WHERE id = ${adjustment.id}`,
      );
      seen.push({
        status: String((result.rows[0] as { status?: unknown } | undefined)?.status),
        outcome: adjustment.status,
      });
    });
    const { id } = await f.run((tx) =>
      f.service.createFromSource(tx, f.scopeA, f.actor(), {
        source: 'return',
        sourceId: randomUUID(),
        reasonCode: 'found',
        warehouseId: f.warehouseId,
        note: null,
        occurredOn: null,
        evidenceDocumentIds: [],
        sodUserIds: [],
        lines: [
          {
            itemId: f.items.cab,
            locationId: f.main.locationId,
            quantityDelta: '1',
            unitValueNpr: '10.00',
          },
        ],
        submit: false,
      }),
    );
    const draft = await f.service.get(id);
    await f.service.discard(id, { expectedVersion: draft.version }, randomUUID());
    expect(seen).toEqual([{ status: 'discarded', outcome: 'rejected' }]);
  });

  it('A22 the owner-policy loader reads under the tenant rule with and without a transaction', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    const load = drizzleStockAdjustmentHeadLoader(drizzle({ client: f.appPool }));
    expect(await load(f.scopeA, draft.id)).toMatchObject({
      status: 'draft',
      requestedBy: f.users.accountant,
    });
    expect(await load(f.scopeB, draft.id)).toBeUndefined();

    const head = await withTx(drizzle({ client: f.appPool }), f.scopeA, systemActor('test'), (tx) =>
      load(f.scopeA, draft.id, { tx, lock: 'share' }),
    );
    expect(head?.status).toBe('draft');

    const policy = new StockAdjustmentOwnerPolicy(load);
    expect(await policy.resource(f.scopeA, draft.id)).toEqual(
      stockAdjustmentRef({
        tenantId: f.scopeA.tenantId,
        organizationId: f.scopeA.organizationId,
        requestedBy: f.users.accountant,
      }),
    );
    expect(await policy.canAttach(f.scopeA, draft.id)).toBe(true);
    expect(await policy.allowsSystemActor()).toBe(false);
  });

  it('A23 versionsOf isolates document versions by organizationId within the same tenant', async () => {
    f.useScope(f.scopeB);
    const docInOrgB = await f.file(randomUUID(), 'clean');

    const readVersions = f.service as unknown as {
      versionsOf: (
        tx: unknown,
        scope: typeof f.scopeA,
        documentIds: readonly string[],
      ) => Promise<{ documentId: string; version: number; status: string }[]>;
    };

    const seenByOrgB = await f.run((tx) => readVersions.versionsOf(tx, f.scopeB, [docInOrgB]));
    expect(seenByOrgB).toEqual([{ documentId: docInOrgB, version: 1, status: 'clean' }]);

    f.useScope(f.scopeA);
    const seenByOrgA = await f.run((tx) => readVersions.versionsOf(tx, f.scopeA, [docInOrgB]));
    expect(seenByOrgA).toEqual([]);
  });
});

function sqlMovements(adjustmentId: string): SQL {
  return sql`SELECT movement_type, quantity, value_npr FROM app.stock_movements
    WHERE tenant_id = ${f.scopeA.tenantId} AND source_type = 'stock_adjustment'
      AND source_id = ${adjustmentId}
    ORDER BY movement_seq`;
}
