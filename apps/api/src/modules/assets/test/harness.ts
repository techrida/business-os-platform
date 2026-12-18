import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

// eslint-disable-next-line no-restricted-imports -- The F23-local integration fixture needs the same pg pool adapter as F07's harness.
import { drizzle as nodeDrizzle } from 'drizzle-orm/node-postgres';
import {
  assetClasses,
  fixedAssets,
  fiscalPeriods,
  fiscalYears,
  scoped,
  vendorBillLines,
  vendorBills,
} from '@bos/db';
import { Dec, moneyToString } from '@bos/money-rules';
import { and, eq } from 'drizzle-orm';
import { vi } from 'vitest';

import type { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { withTx } from '../../../platform/db/tx';
import type { ApprovalsService } from '../../approvals/requests.service';
import { createLoaderHarness, type World } from '../../gl/loaders/test/harness';

const BS_2083_PERIODS = [
  { periodNo: 1, bsMonth: 4, name: 'Shrawan 2083', startDate: '2026-07-17', endDate: '2026-08-16' },
  { periodNo: 2, bsMonth: 5, name: 'Bhadau 2083', startDate: '2026-08-17', endDate: '2026-09-16' },
  { periodNo: 3, bsMonth: 6, name: 'Ashwin 2083', startDate: '2026-09-17', endDate: '2026-10-17' },
  { periodNo: 4, bsMonth: 7, name: 'Kartik 2083', startDate: '2026-10-18', endDate: '2026-11-16' },
  { periodNo: 5, bsMonth: 8, name: 'Mangsir 2083', startDate: '2026-11-17', endDate: '2026-12-15' },
  { periodNo: 6, bsMonth: 9, name: 'Poush 2083', startDate: '2026-12-16', endDate: '2027-01-14' },
] as const;

export function hasPostingComponent(
  payload: unknown,
  expected: { key: string; amount?: string },
): boolean {
  if (typeof payload !== 'object' || payload === null) return false;
  const rawComponents: unknown = Reflect.get(payload, 'components');
  const components: unknown[] = Array.isArray(rawComponents) ? rawComponents : [];
  return components.some((component) => {
    if (typeof component !== 'object' || component === null) return false;
    const key: unknown = Reflect.get(component, 'key');
    const amount: unknown = Reflect.get(component, 'amount');
    return key === expected.key && (expected.amount === undefined || amount === expected.amount);
  });
}

export function createAssetsServiceStubs(w: World) {
  const caller = {
    current: () => ({ scope: w.scope, actor: w.user, principal: {} as Principal }),
  };
  const audit = { record: vi.fn(() => Promise.resolve()) } as unknown as AuditService;
  const submit = vi.fn(() => Promise.resolve({ status: 'pending' as const, requestId: null }));
  const approvals = { submit } as unknown as ApprovalsService;
  return { caller, audit, submit, approvals };
}

/** F23's wrapper keeps its bill fixture local; the shared F07 harness remains unchanged. */
export async function createAssetsHarness() {
  const harness = await createLoaderHarness(nodeDrizzle);
  let seq = 0;

  async function billLine(w: World, quantity: string) {
    const approved = await harness.approveBill(w, {
      invoiceDate: '2026-04-14',
      lines: [{ net: '100.00', vat: '0.00' }],
    });

    return withTx(harness.db, w.scope, w.user, async (tx) => {
      const [before] = await tx
        .select({ id: vendorBillLines.id, netAmount: vendorBillLines.netAmount })
        .from(vendorBillLines)
        .where(
          and(
            eq(vendorBillLines.tenantId, w.scope.tenantId),
            eq(vendorBillLines.organizationId, w.scope.organizationId),
            eq(vendorBillLines.vendorBillId, approved.billId),
          ),
        )
        .limit(1);
      if (!before) throw new Error('F23 bill fixture did not return a bill line');

      const [line] = await tx
        .update(vendorBillLines)
        .set({ quantity, unitPrice: moneyToString(new Dec(before.netAmount).div(quantity)) })
        .where(
          and(
            eq(vendorBillLines.tenantId, w.scope.tenantId),
            eq(vendorBillLines.organizationId, w.scope.organizationId),
            eq(vendorBillLines.id, before.id),
          ),
        )
        .returning({ id: vendorBillLines.id, quantity: vendorBillLines.quantity });
      const [bill] = await tx
        .select({ id: vendorBills.id, number: vendorBills.number })
        .from(vendorBills)
        .where(scoped(w.scope).where(vendorBills, eq(vendorBills.id, approved.billId)))
        .limit(1);

      if (!line || !bill?.number) {
        throw new Error('F23 bill fixture did not return a bill line and bill number');
      }
      return { id: line.id, billId: bill.id, billNumber: bill.number, quantity: line.quantity };
    });
  }

  async function newWorldWithPeriods(state: 'trial' | 'live' = 'trial') {
    const w = await harness.newWorld();
    await harness.seedBooks(w, { state });
    const scope = w.scope;
    const year = await withTx(harness.db, scope, w.user, (tx) =>
      tx
        .insert(fiscalYears)
        .values({
          ...scope,
          label: `2083/${String(++seq).padStart(2, '0')}`,
          startDate: '2026-07-17',
          endDate: '2027-07-16',
          createdBy: w.user.id,
        })
        .returning({ id: fiscalYears.id }),
    );
    const fiscalYearId = year[0]!.id;
    const periods = await withTx(harness.db, scope, w.user, (tx) =>
      tx
        .insert(fiscalPeriods)
        .values(BS_2083_PERIODS.map((item) => ({ ...scope, fiscalYearId, bsYear: 2083, ...item })))
        .returning(),
    );
    return { ...w, periods };
  }

  async function createAssetClass(
    w: World,
    options: {
      name?: string;
      method?: 'straight_line' | 'diminishing_balance' | 'none';
      usefulLifeMonths?: number | null;
      rateBp?: number | null;
      residualPct?: string;
      isExample?: boolean;
    } = {},
  ) {
    const values = await withTx(harness.db, w.scope, w.user, (tx) =>
      tx
        .insert(assetClasses)
        .values({
          ...w.scope,
          name: options.name ?? `Class ${randomUUID()}`,
          method: options.method ?? 'straight_line',
          usefulLifeMonths: options.usefulLifeMonths ?? 36,
          rateBp: options.rateBp ?? null,
          residualPct: options.residualPct ?? '0',
          isExample: options.isExample ?? false,
        })
        .returning(),
    );
    return values[0]!;
  }

  async function createFixedAsset(
    w: World,
    classId: string,
    options: {
      cost?: string;
      inServiceOn?: string;
      openingAccumulated?: string;
      status?: 'active' | 'draft';
    } = {},
  ) {
    const n = ++seq;
    const values = await withTx(harness.db, w.scope, w.user, (tx) =>
      tx
        .insert(fixedAssets)
        .values({
          ...w.scope,
          number: `FA-2083/84-${String(n).padStart(6, '0')}`,
          seq: n,
          fiscalYear: '2083/84',
          name: `Laptop ${n}`,
          assetClassId: classId,
          acquiredOn: '2026-07-17',
          inServiceOn: options.inServiceOn ?? '2026-07-17',
          cost: options.cost ?? '120000.00',
          openingAccumulated: options.openingAccumulated ?? '0.00',
          status: options.status ?? 'active',
        })
        .returning(),
    );
    return values[0]!;
  }

  return {
    ...harness,
    billLine,
    newWorldWithPeriods,
    createAssetClass,
    createFixedAsset,
  };
}

export type AssetsHarness = Awaited<ReturnType<typeof createAssetsHarness>>;
export type AssetsPeriodWorld = Awaited<ReturnType<AssetsHarness['newWorldWithPeriods']>>;
