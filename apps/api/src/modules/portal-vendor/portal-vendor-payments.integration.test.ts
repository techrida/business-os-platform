// S09 real payment-status integration: F11 payout commands and PayoutReadService feed the vendor portal view.
// Run: pnpm --filter @bos/api exec vitest run src/modules/portal-vendor/portal-vendor-payments.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { type Permission, type Scope } from '@bos/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import { SettingsService } from '../../platform/settings/settings.service';
import { PayoutReadService } from '../payouts/payout-read.service';
import { createPayoutsWorldHarness, type PayoutRequest } from '../payouts/test/harness';
import type { VendorPortalCaller } from '../portal/vendor-portal.caller';
import { VendorPortalService } from './portal-vendor.service';
import { DrizzleVendorPortalStore } from './portal-vendor.store';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');
const PAID_ON = '2026-11-20';

let h: Awaited<ReturnType<typeof createPayoutsWorldHarness>>;

const portalCurrent: { principal: Principal | null } = { principal: null };
const portalCaller: VendorPortalCaller = {
  current: () => {
    if (portalCurrent.principal === null) throw new Error('no vendor principal');
    return portalCurrent.principal;
  },
};

beforeAll(async () => {
  h = await createPayoutsWorldHarness({ rls: false, now, paidOn: PAID_ON });
});

afterAll(async () => {
  await h?.close();
});

function setPortalVendor(vendorId: string): void {
  portalCurrent.principal = {
    userId: randomUUID(),
    zitadelUserId: `z-${vendorId.slice(0, 8)}`,
    ...h.A.scope,
    orgKind: 'vendor',
    partyId: vendorId,
    idpOrgId: 's09-test',
    roles: ['vendor_user'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>([['portal.vendor.read', 'customer_org']]),
  };
}

function vendorPortal(): VendorPortalService {
  // Testcontainers uses a bare Drizzle pool; the request-scoped tenant pool used by the API is not active here.
  const settings = { get: () => Promise.resolve(true) } as unknown as SettingsService;
  return new VendorPortalService(
    portalCaller,
    new DrizzleVendorPortalStore(h.db),
    {} as never,
    () => now,
    {} as never,
    new PayoutReadService(h.db),
    settings,
  );
}

async function recordAndConfirm(req: PayoutRequest, amount = '300.00') {
  const recorder = h.payoutsAs(h.U.acct, 'accountant');
  const confirmer = h.payoutsAs(h.U.fin, 'finance');
  const recorded = await recorder.record(
    h.recordBody(req, amount, {
      bankReference: `S09-${randomUUID().slice(0, 8)}`,
      proofDocumentIds: [await h.proof(req.requestId)],
    }),
    randomUUID(),
  );
  const confirmed = await confirmer.confirmCommand(
    recorded.id,
    { expectedVersion: 1 },
    randomUUID(),
  );
  return { recorded, confirmed, confirmer };
}

describe('vendor portal real payment status (F11)', () => {
  it('R1 shows a confirmed F11 payment and leaves a recorded payout hidden', async () => {
    const { v, bill, req } = await h.payable();
    const portal = vendorPortal();
    setPortalVendor(v.vendorId);

    const recorded = await h.payoutsAs(h.U.acct, 'accountant').record(
      h.recordBody(req, '300.00', {
        bankReference: 'S09-R1',
        proofDocumentIds: [await h.proof(req.requestId)],
      }),
      randomUUID(),
    );
    await expect(portal.getBill(bill.billId)).resolves.toMatchObject({
      status: 'approved_for_payment',
      paidAmount: '0.00',
      lastPaidOn: null,
      paymentStatusShown: true,
      payments: [],
    });

    await h
      .payoutsAs(h.U.fin, 'finance')
      .confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID());
    await expect(portal.getBill(bill.billId)).resolves.toMatchObject({
      status: 'partly_paid',
      paidAmount: '300.00',
      lastPaidOn: PAID_ON,
      tdsAmount: '0.00',
      paymentStatusShown: true,
      payments: [{ paidOn: PAID_ON, amount: '300.00', reference: 'S09-R1' }],
    });
  });

  it('R2 removes a reversed F11 payment from the vendor view', async () => {
    const { v, bill, req } = await h.payable();
    const portal = vendorPortal();
    setPortalVendor(v.vendorId);
    const { recorded, confirmed, confirmer } = await recordAndConfirm(req);

    await expect(portal.getBill(bill.billId)).resolves.toMatchObject({
      status: 'partly_paid',
      paidAmount: '300.00',
      payments: [{ amount: '300.00' }],
    });
    await confirmer.reverseCommand(
      recorded.id,
      { expectedVersion: confirmed.version, reason: 'S09 integration reversal' },
      randomUUID(),
    );

    await expect(portal.getBill(bill.billId)).resolves.toMatchObject({
      status: 'approved_for_payment',
      paidAmount: '0.00',
      lastPaidOn: null,
      paymentStatusShown: true,
      payments: [],
    });
  });
});
