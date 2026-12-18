import { randomUUID } from 'node:crypto';

import { stockSerials } from '@bos/db';
import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { sourceNumbers } from '../stock/source-numbers';
import { failure, failureDetails } from '../test/harness';
import {
  closeStockIssuesTestKit,
  createStockIssuesTestKit,
  type StockIssuesTestKit,
} from './test/stock-issues-test-kit';

let h: StockIssuesTestKit;

async function movementRows(issueId: string) {
  const { rows } = await h.ownerPool.query<{
    id: string;
    movement_type: string;
    quantity: string;
    value_npr: string;
    source_type: string;
    reverses_movement_id: string | null;
  }>(
    'SELECT id, movement_type, quantity, value_npr, source_type, reverses_movement_id FROM app.stock_movements WHERE tenant_id = $1 AND organization_id = $2 AND source_id = $3 ORDER BY created_at, id',
    [h.scopeA.tenantId, h.scopeA.organizationId, issueId],
  );
  return rows;
}

async function balance(itemId: string) {
  const { rows } = await h.ownerPool.query<{ quantity: string; reserved: string }>(
    'SELECT quantity, reserved FROM app.stock_balances WHERE tenant_id = $1 AND organization_id = $2 AND item_id = $3 AND location_id = $4 AND batch_id IS NULL',
    [h.scopeA.tenantId, h.scopeA.organizationId, itemId, h.main.locationId],
  );
  return rows[0];
}

function line(itemId: string, quantity: string, serialIds?: string[]) {
  return {
    itemId,
    locationId: h.main.locationId,
    quantity,
    ...(serialIds ? { serialIds } : {}),
  };
}

async function createDraft(
  itemId: string,
  quantity: string,
  serialIds?: string[],
  projectId = h.activeProjectId,
) {
  return h.service.create(
    h.issueBody({
      purpose: 'project',
      projectId,
      costCenterId: h.costCenterId,
      lines: [line(itemId, quantity, serialIds)],
    }),
    randomUUID(),
  );
}

beforeAll(async () => {
  h = await createStockIssuesTestKit();
}, 180_000);

afterAll(async () => {
  if (h) await closeStockIssuesTestKit(h);
});

describe('stock issue draft integration', () => {
  it('I1 a project issue needs an open project of this entity', async () => {
    const itemId = await h.createItem();
    const issueLine = { itemId, locationId: h.main.locationId, quantity: '1' };
    const created = await h.service.create(
      h.issueBody({ purpose: 'project', projectId: h.activeProjectId, lines: [issueLine] }),
      randomUUID(),
    );
    expect(created).toMatchObject({ status: 'draft', number: null, projectId: h.activeProjectId });

    expect(
      await failure(
        h.service.create(
          h.issueBody({ purpose: 'project', projectId: h.completedProjectId, lines: [issueLine] }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, message: 'Stock can be issued only to an open project.' });
    expect(
      await failure(
        h.service.create(
          h.issueBody({ purpose: 'project', projectId: h.draftProjectId, lines: [issueLine] }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, message: 'Stock can be issued only to an open project.' });
    expect(
      await failure(
        h.service.create(
          h.issueBody({
            purpose: 'project',
            projectId: h.otherEntityProjectId,
            lines: [issueLine],
          }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 404, message: 'Project not found' });
    expect(
      await failure(
        h.service.create(
          h.issueBody({
            purpose: 'internal_use',
            projectId: h.activeProjectId,
            lines: [issueLine],
          }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 422,
      message: 'A project is named only when the purpose is Project.',
    });

    expect(
      await failure(
        h.service.create(
          h.issueBody({ departmentId: h.retiredDepartmentId, lines: [issueLine] }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, message: 'This department is retired.' });
    expect(
      await failure(
        h.service.create(
          h.issueBody({ costCenterId: h.inactiveCostCenterId, lines: [issueLine] }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, message: 'This cost centre is inactive.' });
    expect(
      await failure(
        h.service.create(
          h.issueBody({ lines: [{ ...issueLine, locationId: h.quarantine.locationId }] }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 422,
      message: 'Stock can be issued only from a storage location of this warehouse.',
    });
    const serviceItem = await h.createItem({ itemType: 'service' });
    expect(
      await failure(
        h.service.create(
          h.issueBody({ lines: [{ ...issueLine, itemId: serviceItem }] }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'item_not_stock' });

    const projects = await h.service.projects({});
    expect(projects.some((project) => project.id === h.activeProjectId)).toBe(true);
    expect(projects.some((project) => project.id === h.completedProjectId)).toBe(false);
    expect(projects.some((project) => project.id === h.draftProjectId)).toBe(false);
    expect(projects.some((project) => project.id === h.otherEntityProjectId)).toBe(false);
  });

  it('I6 edits and discards a draft only, with the current version', async () => {
    const firstItem = await h.createItem();
    const nextItem = await h.createItem();
    const created = await h.service.create(
      h.issueBody({ lines: [{ itemId: firstItem, locationId: h.main.locationId, quantity: '2' }] }),
      randomUUID(),
    );
    const changed = await h.service.update(
      created.id,
      { purpose: 'internal_use', projectId: null, expectedVersion: 1 },
      randomUUID(),
    );
    expect(changed).toMatchObject({ purpose: 'internal_use', version: 2 });
    expect(
      await failure(h.service.update(created.id, { expectedVersion: 1 }, randomUUID())),
    ).toMatchObject({ status: 409, code: 'conflict' });

    const edited = await h.service.update(
      created.id,
      {
        expectedVersion: 2,
        lines: [{ itemId: nextItem, locationId: h.main.locationId, quantity: '3' }],
      },
      randomUUID(),
    );
    expect(edited.lines).toHaveLength(1);
    expect(edited.lines[0]).toMatchObject({ itemId: nextItem, lineNo: 1, quantity: '3.0000' });
    const discarded = await h.service.discard(
      created.id,
      { expectedVersion: edited.version },
      randomUUID(),
    );
    expect(discarded.status).toBe('discarded');
    expect(
      await failure(
        h.service.update(created.id, { expectedVersion: discarded.version }, randomUUID()),
      ),
    ).toMatchObject({ status: 409, message: 'Only a draft issue can be changed.' });

    const audit = await h.ownerPool.query<{ action: string }>(
      "SELECT action FROM audit.audit_events WHERE entity_id = $1 AND action = 'inventory.issue.discarded'",
      [created.id],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(['inventory.issue.discarded']);
  });
});

describe('stock issue posting integration', () => {
  it('I2 posting takes stock out at cost and numbers the issue', async () => {
    const itemId = await h.createItem();
    await h.receive({ itemId, quantity: '10', valueNpr: '1000.00' });
    await h.receive({ itemId, quantity: '5', valueNpr: '650.00' });
    const created = await createDraft(itemId, '4');
    const key = randomUUID();
    const posted = await h.service.post(
      created.id,
      { occurredOn: h.date(), expectedVersion: created.version },
      key,
    );
    expect(posted.status).toBe('posted');
    expect(posted.number).toMatch(/^ISS-/);
    expect(posted.lines[0]?.costNpr).toBe('440.00');
    expect(await balance(itemId)).toMatchObject({ quantity: '11.0000', reserved: '0.0000' });
    expect(await movementRows(created.id)).toMatchObject([
      {
        movement_type: 'issue',
        quantity: '-4.0000',
        value_npr: '-440.00',
        source_type: 'stock_issue',
      },
    ]);
    expect(
      (
        await h.service.post(
          created.id,
          { occurredOn: h.date(), expectedVersion: created.version },
          key,
        )
      ).id,
    ).toBe(posted.id);
    expect(await movementRows(created.id)).toHaveLength(1);
    const numbers = await h.run(
      (tx) => sourceNumbers(tx, h.scopeA, [{ sourceType: 'stock_issue', sourceId: created.id }]),
      h.scopeA,
    );
    expect(numbers.get('stock_issue:' + created.id)).toBe(posted.number);

    const tooMuch = await createDraft(itemId, '12');
    expect(
      await failure(
        h.service.post(
          tooMuch.id,
          { occurredOn: h.date(), expectedVersion: tooMuch.version },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, code: 'stock_insufficient' });
    expect(await h.service.get(tooMuch.id)).toMatchObject({ status: 'draft', number: null });
  });

  it('I3 sends event 9 with the project, department, cost centre and purpose', async () => {
    const itemId = await h.createItem();
    await h.receive({ itemId, quantity: '2', valueNpr: '200.00' });
    h.posting.events.length = 0;
    const created = await createDraft(itemId, '1');
    const posted = await h.service.post(
      created.id,
      { occurredOn: h.date(), expectedVersion: 1 },
      randomUUID(),
    );
    expect(h.posting.events).toHaveLength(1);
    expect(h.posting.events[0]).toMatchObject({
      eventType: 'supply.stock_issue.confirmed',
      sourceType: 'stock_issue',
      sourceId: created.id,
      documentNumber: posted.number,
      components: [
        {
          key: 'issue_project',
          amount: '100.00',
          link: { ownerType: 'catalog_category' },
          dims: {
            projectId: h.activeProjectId,
            departmentId: h.departmentId,
            costCenterId: h.costCenterId,
          },
        },
      ],
    });

    h.posting.events.length = 0;
    const internal = await h.service.create(
      h.issueBody({ purpose: 'internal_use', lines: [line(itemId, '1')] }),
      randomUUID(),
    );
    const internalPosted = await h.service.post(
      internal.id,
      { occurredOn: h.date(), expectedVersion: 1 },
      randomUUID(),
    );
    expect(h.posting.events[0]).toMatchObject({
      eventType: 'supply.stock_issue.confirmed',
      documentNumber: internalPosted.number,
      components: [{ key: 'issue_internal', dims: { departmentId: h.departmentId } }],
    });
    expect(h.posting.events[0]?.components[0]?.dims).not.toHaveProperty('projectId');
  });

  it('I4 serial units leave at their own cost and missing serial or batch tracking is refused', async () => {
    const serialItem = await h.createItem({ tracking: 'serial' });
    await h.receive({
      itemId: serialItem,
      quantity: '2',
      valueNpr: '2000.00',
      serials: [
        { serialNo: 'SN-1-' + randomUUID().slice(0, 6), costNpr: '900.00' },
        { serialNo: 'SN-2-' + randomUUID().slice(0, 6), costNpr: '1100.00' },
      ],
    });
    const serialRows = await h.run(
      (tx) =>
        tx
          .select({ id: stockSerials.id, serialNo: stockSerials.serialNo })
          .from(stockSerials)
          .where(sql`item_id = ${serialItem}`),
      h.scopeA,
    );
    const chosen = serialRows.find((serial) => serial.serialNo.startsWith('SN-2-'))!;
    const serialDraft = await createDraft(serialItem, '1', [chosen.id]);
    const serialPosted = await h.service.post(
      serialDraft.id,
      { occurredOn: h.date(), expectedVersion: 1 },
      randomUUID(),
    );
    expect(serialPosted.lines[0]?.costNpr).toBe('1100.00');
    const updated = await h.run(
      (tx) =>
        tx
          .select({ status: stockSerials.status })
          .from(stockSerials)
          .where(sql`id = ${chosen.id}`),
      h.scopeA,
    );
    expect(updated[0]?.status).toBe('issued');

    const repeated = await createDraft(serialItem, '1', [chosen.id]);
    expect(
      await failure(
        h.service.post(repeated.id, { occurredOn: h.date(), expectedVersion: 1 }, randomUUID()),
      ),
    ).toMatchObject({ status: 409, code: 'serial_not_available' });
    const missingSerials = await createDraft(serialItem, '1');
    expect(
      await failure(
        h.service.post(
          missingSerials.id,
          { occurredOn: h.date(), expectedVersion: 1 },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, code: 'serials_required' });

    const batchItem = await h.createItem({ tracking: 'batch' });
    const batchDraft = await createDraft(batchItem, '1');
    expect(
      await failure(
        h.service.post(batchDraft.id, { occurredOn: h.date(), expectedVersion: 1 }, randomUUID()),
      ),
    ).toMatchObject({ status: 422, code: 'batch_required' });
  });

  it('I5 undo restores exact stock and cost and prevents a second or partial undo', async () => {
    const itemId = await h.createItem();
    await h.receive({ itemId, quantity: '10', valueNpr: '1000.00' });
    const original = await createDraft(itemId, '4');
    const posted = await h.service.post(
      original.id,
      { occurredOn: h.date(), expectedVersion: 1 },
      randomUUID(),
    );
    const originalMovement = (await movementRows(original.id))[0]!;
    expect(
      await failure(
        h.service.reverse(
          original.id,
          {
            reason: 'Partial',
            occurredOn: h.date(),
            lines: [{ issueLineId: posted.lines[0]!.id, quantity: '3' }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({
      status: 422,
      message: 'An issue is undone as a whole. Include every line with its full quantity.',
    });
    const reversal = await h.service.reverse(
      original.id,
      {
        reason: 'Wrong project',
        occurredOn: h.date(),
        lines: [{ issueLineId: posted.lines[0]!.id, quantity: '4' }],
      },
      randomUUID(),
    );
    expect(reversal).toMatchObject({
      status: 'posted',
      isReversal: true,
      reversesIssueId: original.id,
    });
    expect(reversal.number).toMatch(/^ISS-/);
    expect(reversal.lines[0]?.costNpr).toBe('400.00');
    const reversalMovement = (await movementRows(reversal.id))[0]!;
    expect(reversalMovement).toMatchObject({
      movement_type: 'issue_reversal',
      quantity: '4.0000',
      value_npr: '400.00',
      reverses_movement_id: originalMovement.id,
    });
    expect(await balance(itemId)).toMatchObject({ quantity: '10.0000', reserved: '0.0000' });
    expect(h.posting.events.at(-1)).toMatchObject({
      eventType: 'supply.stock_issue.reversed',
      reverses: {
        sourceType: 'stock_issue',
        sourceId: original.id,
        eventType: 'supply.stock_issue.confirmed',
      },
    });
    expect((await h.service.get(original.id)).can.reverse).toBe(false);
    expect((await h.service.get(original.id)).lines[0]?.reversedQuantity).toBe('4.0000');
    expect(
      await failure(
        h.service.reverse(
          original.id,
          {
            reason: 'Again',
            occurredOn: h.date(),
            lines: [{ issueLineId: posted.lines[0]!.id, quantity: '4' }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, message: 'This issue has already been undone.' });
    expect(
      await failure(
        h.service.reverse(
          reversal.id,
          {
            reason: 'Again',
            occurredOn: h.date(),
            lines: [{ issueLineId: reversal.lines[0]!.id, quantity: '4' }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, message: 'An undo cannot be undone.' });
    expect(
      await failure(
        h.service.reverse(
          original.id,
          {
            reason: 'Partial',
            occurredOn: h.date(),
            lines: [{ issueLineId: posted.lines[0]!.id, quantity: '3' }],
          },
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 409, message: 'This issue has already been undone.' });
  });

  it('I7 lists by filters and hides costs outside the entity or without the grant', async () => {
    const itemId = await h.createItem();
    const projectId = await h.createProject(h.scopeA, 'planned');
    await h.receive({ itemId, quantity: '2', valueNpr: '100.00' });
    const project = await createDraft(itemId, '1', undefined, projectId);
    const posted = await h.service.post(
      project.id,
      { occurredOn: h.date(), expectedVersion: 1 },
      randomUUID(),
    );
    const internal = await h.service.create(
      h.issueBody({ purpose: 'internal_use', lines: [line(itemId, '1')] }),
      randomUUID(),
    );
    const discarded = await h.service.discard(
      internal.id,
      { expectedVersion: internal.version },
      randomUUID(),
    );

    const statusRows = await h.service.list({
      status: ['posted'],
      projectId,
      limit: 50,
      offset: 0,
    });
    expect(statusRows.total).toBe(1);
    expect(statusRows.rows[0]?.id).toBe(project.id);
    const purposeRows = await h.service.list({
      purpose: ['project'],
      projectId,
      limit: 50,
      offset: 0,
    });
    expect(purposeRows.total).toBe(1);
    expect((await h.service.get(project.id)).lines[0]?.costNpr).toBe('50.00');
    h.current.grants = new Map([['inventory.stock.read', 'all']]);
    const hidden = await h.service.get(project.id);
    expect(hidden.lines[0]).not.toHaveProperty('costNpr');
    h.current.grants = new Map([
      ['inventory.stock.read', 'all'],
      ['inventory.stock.move', 'all'],
      ['inventory.cost.read', 'all'],
    ]);
    h.current.scope = h.scopeB;
    expect(await failure(h.service.get(project.id))).toMatchObject({
      status: 404,
      message: 'Issue not found',
    });
    h.current.scope = h.scopeA;
    expect(discarded.status).toBe('discarded');
    expect(posted.number).toMatch(/^ISS-/);
  });

  it('I8 races, a closed period and rollback leave stock and numbering consistent', async () => {
    const itemId = await h.createItem();
    await h.receive({ itemId, quantity: '1', valueNpr: '100.00' });
    const one = await createDraft(itemId, '1');
    const two = await createDraft(itemId, '1');
    const results = await Promise.allSettled([
      h.service.post(one.id, { occurredOn: h.date(), expectedVersion: 1 }, randomUUID()),
      h.service.post(two.id, { occurredOn: h.date(), expectedVersion: 1 }, randomUUID()),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    if (!rejected || rejected.status !== 'rejected') throw new Error('missing stock refusal');
    expect(failureDetails(rejected.reason)).toMatchObject({
      status: 409,
      code: 'stock_insufficient',
    });

    const winner = results.find((result) => result.status === 'fulfilled');
    if (!winner || winner.status !== 'fulfilled') throw new Error('no posted issue');
    const reversalBody = {
      reason: 'Race',
      occurredOn: h.date(),
      lines: [{ issueLineId: winner.value.lines[0]!.id, quantity: '1' }],
    };
    const reversals = await Promise.allSettled([
      h.service.reverse(winner.value.id, reversalBody, randomUUID()),
      h.service.reverse(winner.value.id, reversalBody, randomUUID()),
    ]);
    expect(reversals.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(reversals.filter((result) => result.status === 'rejected')).toHaveLength(1);

    const closedItem = await h.createItem();
    await h.receive({ itemId: closedItem, quantity: '1', valueNpr: '25.00' });
    const closed = await createDraft(closedItem, '1');
    h.posting.failNext = new ConflictException({
      code: 'PERIOD_CLOSED',
      periodName: 'Shrawan',
      accountingDate: h.date(),
    });
    expect(
      await failure(
        h.service.post(closed.id, { occurredOn: h.date(), expectedVersion: 1 }, randomUUID()),
      ),
    ).toMatchObject({ status: 409, code: 'PERIOD_CLOSED' });
    h.posting.failNext = null;
    expect(await h.service.get(closed.id)).toMatchObject({ status: 'draft', number: null });
    expect(await movementRows(closed.id)).toHaveLength(0);
  });
});
