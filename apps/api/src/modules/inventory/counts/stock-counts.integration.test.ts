import { randomUUID } from 'node:crypto';

import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { systemActor, withTx } from '../../../platform/db/tx';
import { createStockCountsFixture, type StockCountsFixture } from './test/stock-counts.fixture';
import { drizzleStockCountHeadLoader } from './stock-count-owner.policy';

let f: StockCountsFixture;

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code?: string; message?: string; reason?: string };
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

beforeAll(async () => {
  f = await createStockCountsFixture();
}, 240_000);

afterAll(async () => {
  if (f) await f.close();
});

beforeEach(() => {
  f.as('accountant');
  f.useScope(f.scopeA);
});

describe('stock counts integration', () => {
  it('A1 creates a draft count and refuses a location of another warehouse', async () => {
    const count = await f.service.create(f.createBody(), randomUUID());
    expect(count).toMatchObject({ status: 'draft', number: null, lines: [] });

    expect(
      await failure(
        f.service.create(
          f.createBody({
            scope: { kind: 'locations', locationIds: [f.base.mainB.locationId] },
          }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 400, code: 'bad_request' });
  });

  it('A2 start creates one line per place, skips transit, and numbers the count', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    const started = await f.service.start(
      draft.id,
      { expectedVersion: draft.version },
      randomUUID(),
    );

    expect(started.status).toBe('counting');
    expect(started.number).toMatch(/^CNT/);
    expect(started.lines).toHaveLength(2);
    expect(
      started.lines.map(({ itemCode, locationCode }) => [
        itemCode.slice(0, 3),
        locationCode.slice(0, 4),
      ]),
    ).toEqual([
      ['CAB', 'MAIN'],
      ['PHN', 'MAIN'],
    ]);
    expect(
      await failure(
        f.service.start(started.id, { expectedVersion: started.version }, randomUUID()),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });
    expect(
      await failure(f.service.start(draft.id, { expectedVersion: draft.version }, randomUUID())),
    ).toMatchObject({ status: 409, code: 'conflict' });
  });

  it("A3 a blind count's view has no system quantity while counting", async () => {
    const blindDraft = await f.service.create(f.createBody({ blind: true }), randomUUID());
    const blindCount = await f.service.start(
      blindDraft.id,
      { expectedVersion: blindDraft.version },
      randomUUID(),
    );
    f.as('counter');
    const blindView = await f.service.get(blindCount.id);
    const hiddenKeys = [
      'systemQuantity',
      'varianceQuantity',
      'varianceValueNpr',
      'missingSerialNos',
      'unexpectedSerialNos',
    ];
    for (const line of blindView.lines) {
      expect(hiddenKeys.filter((key) => key in line)).toEqual([]);
    }

    f.as('accountant');
    const visibleDraft = await f.service.create(f.createBody({ blind: false }), randomUUID());
    const visibleCount = await f.service.start(
      visibleDraft.id,
      { expectedVersion: visibleDraft.version },
      randomUUID(),
    );
    expect(visibleCount.lines.find((line) => line.itemCode.startsWith('CAB'))?.systemQuantity).toBe(
      '10.0000',
    );
  });

  it('A4 entering counts checks serials and the count', async () => {
    await f.moveSerial('P-3', f.main, f.quarantine);
    try {
      const draft = await f.service.create(f.createBody(), randomUUID());
      const started = await f.service.start(
        draft.id,
        { expectedVersion: draft.version },
        randomUUID(),
      );
      const cab = started.lines.find((line) => line.itemCode.startsWith('CAB'))!;
      const phnMain = started.lines.find(
        (line) => line.itemCode.startsWith('PHN') && line.locationId === f.main.locationId,
      )!;
      const phnQuarantine = started.lines.find(
        (line) => line.itemCode.startsWith('PHN') && line.locationId === f.quarantine.locationId,
      )!;

      f.as('counter');
      expect(
        await failure(
          f.service.putLines(
            started.id,
            { lines: [{ lineId: phnMain.id, countedQuantity: '2', serialNos: ['P-1'] }] },
            randomUUID(),
          ),
        ),
      ).toMatchObject({ status: 422, code: 'serials_required' });
      expect(
        await failure(
          f.service.putLines(
            started.id,
            { lines: [{ lineId: cab.id, countedQuantity: '1', serialNos: ['CAB-1'] }] },
            randomUUID(),
          ),
        ),
      ).toMatchObject({ status: 400, code: 'bad_request' });
      expect(
        await failure(
          f.service.putLines(
            started.id,
            {
              lines: [
                { lineId: phnMain.id, countedQuantity: '1', serialNos: ['P-1'] },
                { lineId: phnQuarantine.id, countedQuantity: '1', serialNos: ['p-1'] },
              ],
            },
            randomUUID(),
          ),
        ),
      ).toMatchObject({ status: 400, code: 'bad_request' });

      await f.service.putLines(
        started.id,
        {
          lines: [
            { lineId: cab.id, countedQuantity: '10' },
            { lineId: phnMain.id, countedQuantity: '2', serialNos: ['P-1', 'P-2'] },
          ],
        },
        randomUUID(),
      );
      expect(
        await failure(
          f.service.submit(started.id, { expectedVersion: started.version }, randomUUID()),
        ),
      ).toMatchObject({
        status: 400,
        code: 'bad_request',
        message: 'Enter a count for every line before you submit (1 left).',
      });
    } finally {
      await f.moveSerial('P-3', f.quarantine, f.main);
    }
  });

  it('A5 submit freezes the system quantity and computes the variance', async () => {
    const draft = await f.service.create(f.createBody({ blind: false }), randomUUID());
    const started = await f.service.start(
      draft.id,
      { expectedVersion: draft.version },
      randomUUID(),
    );
    const cab = started.lines.find((line) => line.itemCode.startsWith('CAB'))!;
    const phn = started.lines.find((line) => line.itemCode.startsWith('PHN'))!;
    const phnQuarantine = started.lines.find(
      (line) => line.itemCode.startsWith('PHN') && line.locationId === f.quarantine.locationId,
    );

    f.as('counter');
    await f.service.putLines(
      started.id,
      {
        lines: [
          { lineId: cab.id, countedQuantity: '8' },
          { lineId: phn.id, countedQuantity: '2', serialNos: ['P-1', 'P-2'] },
          ...(phnQuarantine
            ? [{ lineId: phnQuarantine.id, countedQuantity: '0', serialNos: [] }]
            : []),
        ],
      },
      randomUUID(),
    );
    const submitted = await f.service.submit(
      started.id,
      { expectedVersion: started.version },
      randomUUID(),
    );

    f.as('accountant');
    try {
      await f.run(
        (tx) =>
          f.base.ledger.postIn(
            tx,
            f.scopeA,
            f.base.actor(),
            { sourceType: 'receipt', sourceId: randomUUID(), occurredOn: f.base.date() },
            [
              {
                sourceLineId: randomUUID(),
                movementType: 'receipt',
                itemId: f.items.cab,
                place: f.main,
                quantity: '5',
                valueNpr: '500.00',
              },
            ],
          ),
        f.scopeA,
      );
      const afterReceipt = await f.service.get(submitted.id);
      const frozenCab = afterReceipt.lines.find((line) => line.itemCode.startsWith('CAB'))!;
      expect(frozenCab).toMatchObject({
        systemQuantity: '10.0000',
        varianceQuantity: '-2.0000',
        varianceValueNpr: '-200.00',
      });
      expect(afterReceipt.variance).toMatchObject({
        quantity: '-3.0000',
        valueNpr: '-700.00',
        percent: '23.1',
      });

      f.as('counter');
      const counterView = await f.service.get(submitted.id);
      const counterCab = counterView.lines.find((line) => line.itemCode.startsWith('CAB'))!;
      expect(counterCab).not.toHaveProperty('varianceValueNpr');
      expect(counterView.variance).not.toHaveProperty('valueNpr');
    } finally {
      f.as('accountant');
      await f.run(
        (tx) =>
          f.base.ledger.postOut(
            tx,
            f.scopeA,
            f.base.actor(),
            { sourceType: 'stock_issue', sourceId: randomUUID(), occurredOn: f.base.date() },
            [
              {
                sourceLineId: randomUUID(),
                movementType: 'issue',
                itemId: f.items.cab,
                place: f.main,
                quantity: '5',
              },
            ],
          ),
        f.scopeA,
      );
    }
  });

  it('A6 submit lists missing and unexpected serial units', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    const started = await f.service.start(
      draft.id,
      { expectedVersion: draft.version },
      randomUUID(),
    );
    const cab = started.lines.find((line) => line.itemCode.startsWith('CAB'))!;
    const phn = started.lines.find((line) => line.itemCode.startsWith('PHN'))!;
    const phnQuarantine = started.lines.find(
      (line) => line.itemCode.startsWith('PHN') && line.locationId === f.quarantine.locationId,
    );

    f.as('counter');
    await f.service.putLines(
      started.id,
      {
        lines: [
          { lineId: cab.id, countedQuantity: '10' },
          { lineId: phn.id, countedQuantity: '3', serialNos: ['p-1', 'P-2', 'Z-7'] },
          ...(phnQuarantine
            ? [{ lineId: phnQuarantine.id, countedQuantity: '0', serialNos: [] }]
            : []),
        ],
      },
      randomUUID(),
    );
    const submitted = await f.service.submit(
      started.id,
      { expectedVersion: started.version },
      randomUUID(),
    );
    const phnResult = submitted.lines.find((line) => line.id === phn.id)!;
    expect(phnResult).toMatchObject({
      missingSerialNos: ['P-3'],
      unexpectedSerialNos: ['Z-7'],
      varianceQuantity: '0.0000',
    });

    const serialRows = await f.run(
      async (tx) =>
        tx.execute<{ serial_no: string; match_status: string; serial_id: string | null }>(sql`
          SELECT serial_no, match_status, serial_id
          FROM app.stock_count_serials
          WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
            AND stock_count_line_id = ${phn.id}
          ORDER BY lower(serial_no)
        `),
      f.scopeA,
    );
    expect(
      serialRows.rows.map(({ serial_no, match_status, serial_id }) => [
        serial_no,
        match_status,
        serial_id === null ? null : 'present',
      ]),
    ).toEqual([
      ['p-1', 'matched', 'present'],
      ['P-2', 'matched', 'present'],
      ['P-3', 'missing', 'present'],
      ['Z-7', 'unexpected', null],
    ]);
  });

  it('A7 review with variance needs a clean count sheet', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    const started = await f.service.start(
      draft.id,
      { expectedVersion: draft.version },
      randomUUID(),
    );
    const cab = started.lines.find((line) => line.itemCode.startsWith('CAB'))!;
    const phn = started.lines.find((line) => line.itemCode.startsWith('PHN'))!;
    const phnQuarantine = started.lines.find(
      (line) => line.itemCode.startsWith('PHN') && line.locationId === f.quarantine.locationId,
    );
    f.as('counter');
    await f.service.putLines(
      started.id,
      {
        lines: [
          { lineId: cab.id, countedQuantity: '8' },
          { lineId: phn.id, countedQuantity: '2', serialNos: ['P-1', 'P-2'] },
          ...(phnQuarantine
            ? [{ lineId: phnQuarantine.id, countedQuantity: '0', serialNos: [] }]
            : []),
        ],
      },
      randomUUID(),
    );
    const submitted = await f.service.submit(
      started.id,
      { expectedVersion: started.version },
      randomUUID(),
    );

    f.as('accountant');
    const review = (version = submitted.version) =>
      f.service.review(submitted.id, { expectedVersion: version }, randomUUID());
    expect(await failure(review())).toMatchObject({ status: 422, code: 'evidence_required' });
    await f.sheet(submitted.id, 'awaiting_content');
    expect(await failure(review())).toMatchObject({ status: 422, code: 'evidence_required' });
    await f.sheet(submitted.id, 'infected');
    expect(await failure(review())).toMatchObject({ status: 409, code: 'document_infected' });
  });

  it('A8 review creates exactly one count adjustment with the counters barred from approving', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    const started = await f.service.start(
      draft.id,
      { expectedVersion: draft.version },
      randomUUID(),
    );
    const cab = started.lines.find((line) => line.itemCode.startsWith('CAB'))!;
    const phn = started.lines.find((line) => line.itemCode.startsWith('PHN'))!;
    const phnQuarantine = started.lines.find(
      (line) => line.itemCode.startsWith('PHN') && line.locationId === f.quarantine.locationId,
    );
    f.as('counter');
    await f.service.putLines(
      started.id,
      {
        lines: [
          { lineId: cab.id, countedQuantity: '8' },
          { lineId: phn.id, countedQuantity: '3', serialNos: ['P-1', 'P-2', 'Z-7'] },
          ...(phnQuarantine
            ? [{ lineId: phnQuarantine.id, countedQuantity: '0', serialNos: [] }]
            : []),
        ],
      },
      randomUUID(),
    );
    const submitted = await f.service.submit(
      started.id,
      { expectedVersion: started.version },
      randomUUID(),
    );
    await f.sheet(submitted.id, 'clean');

    f.as('accountant');
    const reviewed = await f.service.review(
      submitted.id,
      { expectedVersion: submitted.version },
      randomUUID(),
    );
    expect(reviewed).toMatchObject({ status: 'adjusting' });
    expect(reviewed.adjustmentId).toEqual(expect.any(String));
    const adjustment = await f.run(
      async (tx) =>
        tx.execute<{
          source: string;
          source_id: string;
          reason_code: string;
          status: string;
          approval_request_id: string;
        }>(sql`
          SELECT source, source_id, reason_code, status, approval_request_id
          FROM app.stock_adjustments
          WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
            AND id = ${reviewed.adjustmentId}
        `),
      f.scopeA,
    );
    expect(adjustment.rows).toHaveLength(1);
    expect(adjustment.rows[0]).toMatchObject({
      source: 'count',
      source_id: submitted.id,
      reason_code: 'count_variance',
      status: 'pending_approval',
    });

    const lines = await f.run(
      async (tx) =>
        tx.execute<{
          item_code: string;
          quantity_delta: string;
          serial_no: string | null;
          unit_value_npr: string | null;
        }>(sql`
          SELECT i.code AS item_code, l.quantity_delta, s.serial_no, l.unit_value_npr
          FROM app.stock_adjustment_lines l
          JOIN app.catalog_items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
          LEFT JOIN app.stock_adjustment_serials s
            ON s.tenant_id = l.tenant_id AND s.stock_adjustment_line_id = l.id
          WHERE l.tenant_id = ${f.scopeA.tenantId} AND l.organization_id = ${f.scopeA.organizationId}
            AND l.stock_adjustment_id = ${reviewed.adjustmentId}
          ORDER BY i.code, l.quantity_delta
        `),
      f.scopeA,
    );
    expect(lines.rows[0]?.item_code).toMatch(/^CAB/);
    expect(lines.rows[1]?.item_code).toMatch(/^PHN/);
    expect(lines.rows[2]?.item_code).toMatch(/^PHN/);
    expect(
      lines.rows.map(({ quantity_delta, serial_no, unit_value_npr }) => ({
        quantity_delta,
        serial_no,
        unit_value_npr,
      })),
    ).toEqual([
      { quantity_delta: '-2.0000', serial_no: null, unit_value_npr: null },
      { quantity_delta: '-1.0000', serial_no: 'P-3', unit_value_npr: null },
      { quantity_delta: '1.0000', serial_no: 'Z-7', unit_value_npr: '500.00' },
    ]);
    const approval = await f.run(
      async (tx) =>
        tx.execute<{ sod_user_ids: string[] }>(sql`
          SELECT sod_user_ids FROM app.approval_requests
          WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
            AND id = ${adjustment.rows[0]!.approval_request_id}
        `),
      f.scopeA,
    );
    expect(approval.rows[0]?.sod_user_ids).toEqual(
      expect.arrayContaining([f.users.counter, f.users.accountant]),
    );
    expect(
      await failure(
        f.service.review(submitted.id, { expectedVersion: reviewed.version }, randomUUID()),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });
  });

  it('A9 approving the adjustment closes the count; a count without variance closes at review', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    const started = await f.service.start(
      draft.id,
      { expectedVersion: draft.version },
      randomUUID(),
    );
    const cab = started.lines.find((line) => line.itemCode.startsWith('CAB'))!;
    const phn = started.lines.find((line) => line.itemCode.startsWith('PHN'))!;
    const phnQuarantine = started.lines.find(
      (line) => line.itemCode.startsWith('PHN') && line.locationId === f.quarantine.locationId,
    );
    f.as('counter');
    await f.service.putLines(
      started.id,
      {
        lines: [
          { lineId: cab.id, countedQuantity: '8' },
          { lineId: phn.id, countedQuantity: '2', serialNos: ['P-1', 'P-2'] },
          ...(phnQuarantine
            ? [{ lineId: phnQuarantine.id, countedQuantity: '0', serialNos: [] }]
            : []),
        ],
      },
      randomUUID(),
    );
    const submitted = await f.service.submit(
      started.id,
      { expectedVersion: started.version },
      randomUUID(),
    );
    await f.sheet(submitted.id, 'clean');
    f.as('accountant');
    const reviewed = await f.service.review(
      submitted.id,
      { expectedVersion: submitted.version },
      randomUUID(),
    );

    f.as('finance');
    await f.base.act(reviewed.adjustmentId!, 'approve');
    f.as('management');
    await f.base.act(reviewed.adjustmentId!, 'approve');
    const closed = await f.service.get(submitted.id);
    expect(closed).toMatchObject({ status: 'closed', adjustmentId: reviewed.adjustmentId });
    const closedHead = await f.run(
      async (tx) =>
        tx.execute<{ closed_at: Date | string | null }>(sql`
          SELECT closed_at FROM app.stock_counts
          WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
            AND id = ${submitted.id}
        `),
      f.scopeA,
    );
    expect(closedHead.rows[0]?.closed_at).not.toBeNull();
    const closedAudit = await f.base.ownerPool.query<{
      meta: { adjustmentId?: string; adjustmentStatus?: string };
    }>(
      `SELECT meta FROM audit.audit_events
       WHERE tenant_id = $1 AND entity_id = $2 AND action = 'inventory.count.closed'`,
      [f.scopeA.tenantId, submitted.id],
    );
    expect(closedAudit.rows[0]?.meta).toMatchObject({
      adjustmentId: reviewed.adjustmentId,
      adjustmentStatus: 'approved',
    });

    f.as('accountant');
    const equalDraft = await f.service.create(f.createBody(), randomUUID());
    const equalStarted = await f.service.start(
      equalDraft.id,
      { expectedVersion: equalDraft.version },
      randomUUID(),
    );
    const equalCab = equalStarted.lines.find((line) => line.itemCode.startsWith('CAB'))!;
    const equalPhn = equalStarted.lines.find((line) => line.itemCode.startsWith('PHN'))!;
    const equalPhnQuarantine = equalStarted.lines.find(
      (line) => line.itemCode.startsWith('PHN') && line.locationId === f.quarantine.locationId,
    );
    f.as('counter');
    await f.service.putLines(
      equalStarted.id,
      {
        lines: [
          { lineId: equalCab.id, countedQuantity: '8' },
          { lineId: equalPhn.id, countedQuantity: '2', serialNos: ['P-1', 'P-2'] },
          ...(equalPhnQuarantine
            ? [{ lineId: equalPhnQuarantine.id, countedQuantity: '0', serialNos: [] }]
            : []),
        ],
      },
      randomUUID(),
    );
    const equalSubmitted = await f.service.submit(
      equalStarted.id,
      { expectedVersion: equalStarted.version },
      randomUUID(),
    );
    f.as('accountant');
    const equalClosed = await f.service.review(
      equalSubmitted.id,
      { expectedVersion: equalSubmitted.version },
      randomUUID(),
    );
    expect(equalClosed).toMatchObject({ status: 'closed', adjustmentId: null });
    const equalClosedHead = await f.run(
      async (tx) =>
        tx.execute<{ closed_at: Date | string | null }>(sql`
          SELECT closed_at FROM app.stock_counts
          WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
            AND id = ${equalSubmitted.id}
        `),
      f.scopeA,
    );
    expect(equalClosedHead.rows[0]?.closed_at).not.toBeNull();
    const noAdjustment = await f.run(
      async (tx) =>
        tx.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM app.stock_adjustments
          WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
            AND source = 'count' AND source_id = ${equalSubmitted.id}
        `),
      f.scopeA,
    );
    expect(Number(noAdjustment.rows[0]?.n ?? 0)).toBe(0);
  });

  it('A10 the only counter cannot review; rejection also closes the count', async () => {
    const selfCountDraft = await f.service.create(f.createBody(), randomUUID());
    const selfCountStarted = await f.service.start(
      selfCountDraft.id,
      { expectedVersion: selfCountDraft.version },
      randomUUID(),
    );
    const selfCab = selfCountStarted.lines.find((line) => line.itemCode.startsWith('CAB'))!;
    const selfPhn = selfCountStarted.lines.find((line) => line.itemCode.startsWith('PHN'))!;
    const selfPhnQuarantine = selfCountStarted.lines.find(
      (line) => line.itemCode.startsWith('PHN') && line.locationId === f.quarantine.locationId,
    );
    f.as('accountant');
    await f.service.putLines(
      selfCountStarted.id,
      {
        lines: [
          { lineId: selfCab.id, countedQuantity: '8' },
          { lineId: selfPhn.id, countedQuantity: '2', serialNos: ['P-1', 'P-2'] },
          ...(selfPhnQuarantine
            ? [{ lineId: selfPhnQuarantine.id, countedQuantity: '0', serialNos: [] }]
            : []),
        ],
      },
      randomUUID(),
    );
    const selfSubmitted = await f.service.submit(
      selfCountStarted.id,
      { expectedVersion: selfCountStarted.version },
      randomUUID(),
    );
    await f.sheet(selfSubmitted.id, 'clean');
    expect(
      await failure(
        f.service.review(
          selfSubmitted.id,
          { expectedVersion: selfSubmitted.version },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 403, reason: 'separation_of_duties' });

    const dualCountDraft = await f.service.create(f.createBody(), randomUUID());
    const dualCountStarted = await f.service.start(
      dualCountDraft.id,
      { expectedVersion: dualCountDraft.version },
      randomUUID(),
    );
    const dualCab = dualCountStarted.lines.find((line) => line.itemCode.startsWith('CAB'))!;
    const dualPhn = dualCountStarted.lines.find((line) => line.itemCode.startsWith('PHN'))!;
    const dualPhnQuarantine = dualCountStarted.lines.find(
      (line) => line.itemCode.startsWith('PHN') && line.locationId === f.quarantine.locationId,
    );
    f.as('counter');
    await f.service.putLines(
      dualCountStarted.id,
      { lines: [{ lineId: dualCab.id, countedQuantity: '7' }] },
      randomUUID(),
    );
    f.as('counter2');
    await f.service.putLines(
      dualCountStarted.id,
      {
        lines: [
          { lineId: dualPhn.id, countedQuantity: '2', serialNos: ['P-1', 'P-2'] },
          ...(dualPhnQuarantine
            ? [{ lineId: dualPhnQuarantine.id, countedQuantity: '0', serialNos: [] }]
            : []),
        ],
      },
      randomUUID(),
    );
    const dualSubmitted = await f.service.submit(
      dualCountStarted.id,
      { expectedVersion: dualCountStarted.version },
      randomUUID(),
    );
    await f.sheet(dualSubmitted.id, 'clean');
    f.as('accountant');
    const dualReviewed = await f.service.review(
      dualSubmitted.id,
      { expectedVersion: dualSubmitted.version },
      randomUUID(),
    );
    expect(dualReviewed.adjustmentId).not.toBeNull();
    f.as('finance');
    await f.base.act(dualReviewed.adjustmentId!, 'reject');
    const rejected = await f.service.get(dualSubmitted.id);
    expect(rejected).toMatchObject({ status: 'closed', adjustmentId: dualReviewed.adjustmentId });
    const rejectedAudit = await f.base.ownerPool.query<{
      meta: { adjustmentId?: string; adjustmentStatus?: string };
    }>(
      `SELECT meta FROM audit.audit_events
       WHERE tenant_id = $1 AND entity_id = $2 AND action = 'inventory.count.closed'`,
      [f.scopeA.tenantId, dualSubmitted.id],
    );
    expect(rejectedAudit.rows[0]?.meta).toMatchObject({
      adjustmentId: dualReviewed.adjustmentId,
      adjustmentStatus: 'rejected',
    });
  });

  it('A11 cancel ends a counting count only', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    const started = await f.service.start(
      draft.id,
      { expectedVersion: draft.version },
      randomUUID(),
    );
    const cancelled = await f.service.cancel(
      started.id,
      { expectedVersion: started.version },
      randomUUID(),
    );
    expect(cancelled).toMatchObject({ status: 'cancelled' });
    const cancelledHead = await f.run(
      async (tx) =>
        tx.execute<{ cancelled_at: Date | string | null }>(sql`
          SELECT cancelled_at FROM app.stock_counts
          WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
            AND id = ${started.id}
        `),
      f.scopeA,
    );
    expect(cancelledHead.rows[0]?.cancelled_at).not.toBeNull();
    const cancelAudit = await f.base.ownerPool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.audit_events
       WHERE tenant_id = $1 AND entity_id = $2 AND action = 'inventory.count.cancelled'`,
      [f.scopeA.tenantId, started.id],
    );
    expect(Number(cancelAudit.rows[0]?.n ?? 0)).toBe(1);

    const submittedDraft = await f.service.create(f.createBody(), randomUUID());
    const submittedStarted = await f.service.start(
      submittedDraft.id,
      { expectedVersion: submittedDraft.version },
      randomUUID(),
    );
    // Put the row into the forbidden target state directly; this test only covers cancel's transition guard.
    await f.run(
      (tx) =>
        tx.execute(sql`
          UPDATE app.stock_counts
          SET status = 'submitted', submitted_at = now(), submitted_by = ${f.users.counter}, version = version + 1
          WHERE tenant_id = ${f.scopeA.tenantId} AND organization_id = ${f.scopeA.organizationId}
            AND id = ${submittedStarted.id}
        `),
      f.scopeA,
    );
    f.as('accountant');
    expect(
      await failure(
        f.service.cancel(
          submittedStarted.id,
          { expectedVersion: submittedStarted.version + 1 },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'invalid_transition' });
  });

  it('A12 the owner-policy loader reads under the tenant rule with and without a transaction', async () => {
    const draft = await f.service.create(f.createBody(), randomUUID());
    const count = await f.service.start(draft.id, { expectedVersion: draft.version }, randomUUID());
    const load = drizzleStockCountHeadLoader(f.base.db);
    expect(await load(f.scopeA, count.id)).toMatchObject({ status: 'counting' });
    expect(await load(f.scopeB, count.id)).toBeUndefined();
    const lockedHead = await withTx(f.base.db, f.scopeA, systemActor('test'), (tx) =>
      load(f.scopeA, count.id, { tx, lock: 'share' }),
    );
    expect(lockedHead).toMatchObject({ status: 'counting' });
  });
});
