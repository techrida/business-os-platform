import { randomUUID } from 'node:crypto';

import { HttpException } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createStockCountsFixture,
  type StockCountsFixture,
} from './test/stock-counts.fixture';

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
      await failure(
        f.service.start(draft.id, { expectedVersion: draft.version }, randomUUID()),
      ),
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
    expect(
      visibleCount.lines.find((line) => line.itemCode.startsWith('CAB'))?.systemQuantity,
    ).toBe('10.0000');
  });
});
