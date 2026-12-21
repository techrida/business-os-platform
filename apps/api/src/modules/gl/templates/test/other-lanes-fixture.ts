import { randomUUID } from 'node:crypto';

import { postingEventType, type PostingEventV2, type PostingLink } from '@bos/contracts';
import { glAccountLinks, glAccounts } from '@bos/db';
import { Dec } from '@bos/money-rules';
import { vi } from 'vitest';

import type { Db } from '../../../../platform/db/db.module';
import { systemActor, withTx } from '../../../../platform/db/tx';
import type { World } from '../../loaders/test/harness';
import type { StockValuationSource } from '../../stock-valuation/stock-valuation.source';

export function createStockSourceStub() {
  const stockLinesByBill = new Map<string, string[]>();
  const stockSource: StockValuationSource = {
    activate: vi.fn().mockResolvedValue({ adjustmentId: randomUUID() }),
    stockBillLineIds: vi.fn<StockValuationSource['stockBillLineIds']>((_tx, _scope, billId) =>
      Promise.resolve(stockLinesByBill.get(billId) ?? []),
    ),
  };
  return { stockLinesByBill, stockSource };
}

export const CATEGORY_ID = '00000000-0000-4000-8000-000000000351';
export const SUPPLY_PARTY_ID = '00000000-0000-4000-8000-000000000352';
export const PEOPLE_EMPLOYEE_ID = '00000000-0000-4000-8000-000000000353';

let fixtureDb: Db | null = null;

export function configureOtherLanesFixture(db: Db): void {
  fixtureDb = db;
}

function sourceTypeOf(eventType: string): string {
  const definition = postingEventType(eventType);
  if (!definition) throw new Error(`unknown posting event type ${eventType}`);
  const sourceType = definition.sourceTypes[0];
  if (!sourceType) throw new Error(`posting event type ${eventType} has no source type`);
  return sourceType;
}

export function supplyEvent(
  eventType: string,
  components: readonly {
    key: string;
    amount: string;
    ownerType?: 'catalog_category' | 'expense_account';
    ownerId?: string;
  }[],
  overrides?: Partial<PostingEventV2>,
): PostingEventV2 {
  return {
    eventType,
    sourceType: sourceTypeOf(eventType),
    sourceId: randomUUID(),
    accountingDate: '2026-11-10',
    documentDate: '2026-11-10',
    currency: 'NPR',
    fxRate: '1',
    party: { kind: 'vendor', id: SUPPLY_PARTY_ID },
    components: components.map((component) => ({
      key: component.key,
      amount: component.amount,
      amountNpr: component.amount,
      link: {
        ownerType: component.ownerType ?? 'catalog_category',
        ownerId: component.ownerId ?? CATEGORY_ID,
      },
    })),
    ...overrides,
  };
}

export function peopleEvent(
  eventType: string,
  components: readonly { key: string; amount: string; link?: PostingLink }[],
  employeeId: string,
): PostingEventV2 {
  return {
    eventType,
    sourceType: sourceTypeOf(eventType),
    sourceId: randomUUID(),
    accountingDate: '2026-11-10',
    documentDate: '2026-11-10',
    currency: 'NPR',
    fxRate: '1',
    party: { kind: 'employee', id: employeeId },
    components: components.map(({ key, amount, link }) => ({
      key,
      amount,
      amountNpr: amount,
      dims: { employeeId },
      ...(link === undefined ? {} : { link }),
    })),
  };
}

export async function linkAccount(
  w: World,
  ownerType: string,
  ownerId: string,
  purpose: string,
  code: string,
): Promise<string> {
  if (fixtureDb === null) throw new Error('other-lanes fixture database was not configured');
  const id = await withTx(fixtureDb, w.scope, systemActor('other-lanes-fixture'), async (tx) => {
    const [account] = await tx
      .insert(glAccounts)
      .values({
        ...w.scope,
        code,
        name: code,
        type: purpose === 'inventory' ? 'asset' : 'expense',
        normalSide: 'debit',
        effectiveFrom: '2000-01-01',
      })
      .returning({ id: glAccounts.id });
    await tx.insert(glAccountLinks).values({
      ...w.scope,
      ownerType,
      ownerId,
      purpose,
      glAccountId: account!.id,
    });
    return account!.id;
  });
  return id;
}

export function grniNet(
  lines: readonly { accountCode: string; side: 'debit' | 'credit'; amountNpr: string }[],
): string {
  const total = lines.reduce((sum, line) => {
    if (line.accountCode !== 'R-grni') return sum;
    const amount = new Dec(line.amountNpr);
    return line.side === 'credit' ? sum.plus(amount) : sum.minus(amount);
  }, new Dec(0));
  return total.toFixed(2);
}
