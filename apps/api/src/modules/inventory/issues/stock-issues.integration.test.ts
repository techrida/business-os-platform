import { randomUUID } from 'node:crypto';

import { HttpException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  closeStockIssuesTestKit,
  createStockIssuesTestKit,
  type StockIssuesTestKit,
} from './test/stock-issues-test-kit';

let h: StockIssuesTestKit;

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { code?: string; message?: string };
      return { status: error.getStatus(), code: body.code, message: body.message ?? '' };
    }
    return { message: error instanceof Error ? error.message : String(error) };
  }
  throw new Error('expected a failure');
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
    const line = { itemId, locationId: h.main.locationId, quantity: '1' };
    const created = await h.service.create(
      h.issueBody({ purpose: 'project', projectId: h.activeProjectId, lines: [line] }),
      randomUUID(),
    );
    expect(created).toMatchObject({ status: 'draft', number: null, projectId: h.activeProjectId });

    expect(
      await failure(
        h.service.create(
          h.issueBody({ purpose: 'project', projectId: h.completedProjectId, lines: [line] }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, message: 'Stock can be issued only to an open project.' });
    expect(
      await failure(
        h.service.create(
          h.issueBody({ purpose: 'project', projectId: h.draftProjectId, lines: [line] }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, message: 'Stock can be issued only to an open project.' });
    expect(
      await failure(
        h.service.create(
          h.issueBody({ purpose: 'project', projectId: h.otherEntityProjectId, lines: [line] }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 404, message: 'Project not found' });
    expect(
      await failure(
        h.service.create(
          h.issueBody({ purpose: 'internal_use', projectId: h.activeProjectId, lines: [line] }),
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
          h.issueBody({ departmentId: h.retiredDepartmentId, lines: [line] }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, message: 'This department is retired.' });
    expect(
      await failure(
        h.service.create(
          h.issueBody({ costCenterId: h.inactiveCostCenterId, lines: [line] }),
          randomUUID(),
        ),
      ),
    ).toMatchObject({ status: 422, message: 'This cost centre is inactive.' });
    expect(
      await failure(
        h.service.create(
          h.issueBody({ lines: [{ ...line, locationId: h.quarantine.locationId }] }),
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
        h.service.create(h.issueBody({ lines: [{ ...line, itemId: serviceItem }] }), randomUUID()),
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
