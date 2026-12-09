// Integration test of the purchase order acknowledgement reminder (unit S07) on a real Postgres (needs Docker).
// Real: migrations, TenantRunner, NotifyService (bell and outbox rows), AuditService, VendorNoticesService, the
// vendor email switch read from app.settings. Faked: the days setting (a stub) and the email queue.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/orders/acknowledgement/po-ack-reminder.sweeper.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../../platform/audit/audit.service';
import { TenantRunner } from '../../../../platform/db/tenant-run';
import type { SettingsService } from '../../../../platform/settings/settings.service';
import { VendorNoticesService } from '../../vendor-notices.service';
import type { PurchaseOrdersCaller } from '../purchase-orders.caller';
import {
  exec,
  issuedPo,
  newVersion,
  notifyOf,
  portalUser,
  setUp,
  tearDown,
  userActor,
  vendor,
  vendorPrincipal,
  type Harness,
  type TestVendor,
} from './acknowledgement.test-harness';
import { PoAckReminderSweeper } from './po-ack-reminder.sweeper';
import { PoAcknowledgementService } from './po-acknowledgement.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const DAY_MS = 24 * 60 * 60_000;
/** A `now` `days` after the real clock: version rows are immutable, so time moves forward instead of back. */
const later = (days: number) => new Date(Date.now() + days * DAY_MS);

let h: Harness;
let sweeper: PoAckReminderSweeper;
let acks: PoAcknowledgementService;
let v: TestVendor;
let vendorUser: string;
const days = 3;

const settingsStub = {
  get: (_scope: unknown, key: string) =>
    key === 'procurement.po_ack_reminder_days'
      ? Promise.resolve(days)
      : Promise.reject(new Error(`unexpected setting ${key}`)),
} as unknown as SettingsService;

/** Turns "Emails to vendors" on or off for entity A (a real settings row, as the sweeper reads it in its tx). */
const setVendorEmails = (on: boolean) =>
  exec(
    h,
    h.scopeA,
    sql`INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
        SELECT ${h.scopeA.tenantId}, ${h.scopeA.organizationId}, 'outbound.vendor_emails',
               coalesce(max(version), 0) + 1, ${JSON.stringify(on)}::jsonb
          FROM app.settings
         WHERE tenant_id = ${h.scopeA.tenantId} AND organization_id = ${h.scopeA.organizationId}
           AND key = 'outbound.vendor_emails'`,
  );

const bellsOf = async (poId: string) =>
  (
    await h.ownerPool.query<{ dedupe_key: string; title: string; user_id: string }>(
      `SELECT dedupe_key, title, user_id FROM app.notifications
        WHERE tenant_id = $1 AND dedupe_key LIKE $2 ORDER BY dedupe_key`,
      [h.scopeA.tenantId, `purchase_order:${poId}:ack_reminder:%`],
    )
  ).rows;

const emailsOf = async (poId: string) =>
  (
    await h.ownerPool.query<{ dedupe_key: string; template: string; to_email: string }>(
      `SELECT dedupe_key, template, to_email FROM app.outbox
        WHERE dedupe_key LIKE $1 ORDER BY dedupe_key`,
      [`purchase_order:${poId}:ack_reminder_email:%`],
    )
  ).rows;

beforeAll(async () => {
  h = await setUp(drizzle);
  const notify = notifyOf(h);
  const audit = new AuditService(h.db);
  sweeper = new PoAckReminderSweeper(
    new TenantRunner(h.db),
    settingsStub,
    notify,
    audit,
    new VendorNoticesService(notify, audit),
  );
  acks = new PoAcknowledgementService(h.db, audit, notify, {} as PurchaseOrdersCaller, {
    inbox: () => Promise.resolve([]),
  });
  v = await vendor(h);
  vendorUser = (await portalUser(h, v)).userId;
});

beforeEach(async () => {
  // Each test counts only its own orders: earlier tests' orders stop being remindable.
  await exec(
    h,
    h.scopeA,
    sql`UPDATE app.purchase_orders SET status = 'closed'
         WHERE tenant_id = ${h.scopeA.tenantId} AND status IN ('issued', 'partially_received')`,
  );
  await setVendorEmails(false);
});

afterAll(async () => {
  await tearDown(h);
});

describe('purchase order acknowledgement reminder', () => {
  it('J1 reminds once after the days', async () => {
    const po = await issuedPo(h, v.partyId);
    const now = later(4);
    expect(await sweeper.sweep(now)).toEqual({ reminded: 1, skipped: 0, failed: 0 });
    const bells = await bellsOf(po);
    expect(bells).toHaveLength(1);
    expect(bells[0]).toMatchObject({
      dedupe_key: `purchase_order:${po}:ack_reminder:1`,
      user_id: h.staffId,
    });
    expect(bells[0]!.title).toMatch(/^Purchase order PO-A-\d+ is not acknowledged$/);
    const audit = await h.ownerPool.query(
      `SELECT 1 FROM audit.audit_events WHERE tenant_id = $1 AND entity_type = 'purchase_orders'
          AND entity_id = $2 AND action = 'procurement.po.ack_reminder_sent'`,
      [h.scopeA.tenantId, po],
    );
    expect(audit.rowCount).toBe(1);
    expect((await sweeper.sweep(now)).reminded).toBe(0);
  });

  it('J2 with vendor emails off no reminder email is written', async () => {
    const po = await issuedPo(h, v.partyId);
    await sweeper.sweep(later(4));
    expect(await bellsOf(po)).toHaveLength(1);
    expect(await emailsOf(po)).toEqual([]);
  });

  it('J3 with vendor emails on each portal user gets one email', async () => {
    const two = await vendor(h);
    const first = await portalUser(h, two);
    const second = await portalUser(h, two);
    await setVendorEmails(true);
    const po = await issuedPo(h, two.partyId);
    expect((await sweeper.sweep(later(4))).reminded).toBe(1);
    const emails = await emailsOf(po);
    expect(emails).toHaveLength(2);
    expect(emails.every((e) => e.template === 'procurement.po_ack_reminder')).toBe(true);
    expect(emails.map((e) => e.dedupe_key.split(':').slice(-2).join(':')).sort()).toEqual(
      [`user:${first.email.toLowerCase()}`, `user:${second.email.toLowerCase()}`].sort(),
    );
  });

  it('J4 not before the days', async () => {
    const po = await issuedPo(h, v.partyId);
    expect(await sweeper.sweep(later(2))).toEqual({ reminded: 0, skipped: 1, failed: 0 });
    expect(await bellsOf(po)).toEqual([]);
  });

  it('J5 an answered version is not reminded', async () => {
    const po = await issuedPo(h, v.partyId);
    await acks.acknowledgeForVendor(
      { scope: h.scopeA, actor: userActor(vendorUser) },
      vendorPrincipal(h, v, vendorUser),
      po,
      { versionNo: 1, decision: 'acknowledged' },
      randomUUID(),
    );
    expect(await sweeper.sweep(later(4))).toEqual({ reminded: 0, skipped: 0, failed: 0 });
    expect(await bellsOf(po)).toEqual([]);
  });

  it('J6 a new version is reminded again', async () => {
    const po = await issuedPo(h, v.partyId);
    expect((await sweeper.sweep(later(4))).reminded).toBe(1);
    await newVersion(h, po);
    expect((await sweeper.sweep(later(5))).reminded).toBe(1);
    expect((await bellsOf(po)).map((b) => b.dedupe_key)).toEqual([
      `purchase_order:${po}:ack_reminder:1`,
      `purchase_order:${po}:ack_reminder:2`,
    ]);
  });
});
