import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { CreateReportLayoutBody, SaveReportLayoutBody } from '@bos/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { ReportLayoutsService } from './report-layouts.service';
import { createReportCaller, seedReportChart } from './test/harness';

let harness: LoaderHarness;
let world: World;
let current: World;
const { caller, audit, auditEvents: auditRows } = createReportCaller(() => current);

beforeAll(async () => {
  harness = await createLoaderHarness(drizzle);
  world = await harness.newWorld();
  current = world;
  await harness.seedBooks(world);
  await seedReportChart(harness.db, world, { skipExisting: true });
});

afterAll(async () => {
  await harness?.stop();
});

describe('report layout creation', () => {
  it('creates from the template or a copy, numbered per kind', async () => {
    const service = new ReportLayoutsService(harness.db, caller as never, audit);
    const templateBody: CreateReportLayoutBody = {
      kind: 'profit_and_loss',
      name: 'Profit and loss template',
    };

    const first = await service.create(templateBody, randomUUID());
    const second = await service.create(
      { ...templateBody, name: 'Copied profit and loss', copyFromId: first.id },
      randomUUID(),
    );

    expect([first.layoutNo, second.layoutNo]).toEqual([1, 2]);
    expect([first.status, second.status]).toEqual(['draft', 'draft']);
    expect([first.isExample, second.isExample]).toEqual([true, true]);
    expect(
      second.lines.map(({ lineNo, label, parentLineNo, kind, selector, sign }) => ({
        lineNo,
        label,
        parentLineNo,
        kind,
        selector,
        sign,
      })),
    ).toEqual(
      first.lines.map(({ lineNo, label, parentLineNo, kind, selector, sign }) => ({
        lineNo,
        label,
        parentLineNo,
        kind,
        selector,
        sign,
      })),
    );
    expect(
      auditRows.filter(
        (entry) =>
          entry.action === 'gl.report_layout.saved' && entry.entityType === 'report_layouts',
      ),
    ).toHaveLength(2);
  });
});

describe('report layout save and activation', () => {
  it('activation refuses unmapped and duplicated accounts', async () => {
    const service = new ReportLayoutsService(harness.db, caller as never, audit);
    const missingEquity = await service.create(
      { kind: 'balance_sheet', name: 'Missing equity' },
      randomUUID(),
    );
    const withoutEquity: SaveReportLayoutBody['lines'] = [
      {
        lineNo: 1,
        label: 'Assets',
        parentLineNo: null,
        kind: 'accounts',
        selector: { types: ['asset'] },
        sign: 1,
      },
      {
        lineNo: 2,
        label: 'Liabilities',
        parentLineNo: null,
        kind: 'accounts',
        selector: { types: ['liability'] },
        sign: -1,
      },
      {
        lineNo: 3,
        label: 'Profit not yet closed',
        parentLineNo: null,
        kind: 'accounts',
        selector: { types: ['income', 'expense'] },
        sign: -1,
      },
      {
        lineNo: 4,
        label: 'Existing system equity',
        parentLineNo: null,
        kind: 'accounts',
        selector: { codes: ['R-opening_balance_equity', 'R-retained_earnings'] },
        sign: -1,
      },
      {
        lineNo: 5,
        label: 'Total liabilities and equity',
        parentLineNo: null,
        kind: 'subtotal',
        selector: { lines: [2, 3, 4] },
        sign: 1,
      },
    ];
    const savedMissing = await service.save(
      missingEquity.id,
      { expectedVersion: missingEquity.version, name: missingEquity.name, lines: withoutEquity },
      randomUUID(),
    );
    await expect(
      service.activate(missingEquity.id, { expectedVersion: savedMissing.version }, randomUUID()),
    ).rejects.toMatchObject({
      status: 422,
      response: {
        code: 'report_layout_unmapped_accounts',
        details: { codes: '3000' },
      },
    });

    const duplicateAsset = await service.create(
      { kind: 'balance_sheet', name: 'Duplicate asset' },
      randomUUID(),
    );
    const duplicateLines: SaveReportLayoutBody['lines'] = [
      {
        lineNo: 1,
        label: 'Current assets',
        parentLineNo: null,
        kind: 'accounts',
        selector: { types: ['asset'] },
        sign: 1,
      },
      {
        lineNo: 2,
        label: 'Fixed assets',
        parentLineNo: null,
        kind: 'accounts',
        selector: { codes: ['1000', '1500'] },
        sign: 1,
      },
      {
        lineNo: 3,
        label: 'Liabilities',
        parentLineNo: null,
        kind: 'accounts',
        selector: { types: ['liability'] },
        sign: -1,
      },
      {
        lineNo: 4,
        label: 'Equity',
        parentLineNo: null,
        kind: 'accounts',
        selector: { types: ['equity'] },
        sign: -1,
      },
      {
        lineNo: 5,
        label: 'Profit not yet closed',
        parentLineNo: null,
        kind: 'accounts',
        selector: { types: ['income', 'expense'] },
        sign: -1,
      },
      {
        lineNo: 6,
        label: 'Total liabilities and equity',
        parentLineNo: null,
        kind: 'subtotal',
        selector: { lines: [3, 4, 5] },
        sign: 1,
      },
    ];
    const savedDuplicate = await service.save(
      duplicateAsset.id,
      { expectedVersion: duplicateAsset.version, name: duplicateAsset.name, lines: duplicateLines },
      randomUUID(),
    );
    await expect(
      service.activate(
        duplicateAsset.id,
        { expectedVersion: savedDuplicate.version },
        randomUUID(),
      ),
    ).rejects.toMatchObject({
      status: 422,
      response: {
        code: 'report_layout_invalid',
        details: { codes: '1000, 1500', problem: 'picked by more than one line' },
      },
    });
  });

  it('save is draft-only; activation retires the previous layout', async () => {
    const service = new ReportLayoutsService(harness.db, caller as never, audit);
    const first = await service.create(
      { kind: 'profit_and_loss', name: 'First profit and loss' },
      randomUUID(),
    );
    const second = await service.create(
      { kind: 'profit_and_loss', name: 'Second profit and loss' },
      randomUUID(),
    );

    await expect(
      service.save(
        second.id,
        {
          expectedVersion: second.version,
          name: 'Invalid formula',
          lines: [
            {
              lineNo: 1,
              label: 'Broken formula',
              parentLineNo: null,
              kind: 'formula',
              selector: { formula: 'L9' },
              sign: 1,
            },
          ],
        },
        randomUUID(),
      ),
    ).rejects.toMatchObject({
      status: 422,
      response: {
        code: 'report_layout_invalid',
        details: { lineNo: 1, problem: 'the formula can use earlier lines only' },
      },
    });

    const activeFirst = await service.activate(
      first.id,
      { expectedVersion: first.version },
      randomUUID(),
    );
    expect(activeFirst.status).toBe('active');
    await expect(
      service.save(
        first.id,
        {
          expectedVersion: activeFirst.version,
          name: 'Cannot save active',
          lines: first.lines.map(({ lineNo, label, parentLineNo, kind, selector, sign }) => ({
            lineNo,
            label,
            parentLineNo,
            kind,
            selector,
            sign,
          })),
        },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'report_layout_not_draft' } });

    const activeSecond = await service.activate(
      second.id,
      { expectedVersion: second.version },
      randomUUID(),
    );
    expect(activeSecond.status).toBe('active');
    expect((await service.detail(first.id)).status).toBe('retired');
    await expect(
      service.activate(second.id, { expectedVersion: second.version }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'conflict' } });
  });
});
