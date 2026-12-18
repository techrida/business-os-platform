import { randomUUID } from 'node:crypto';

import type { Permission } from '@bos/contracts';
import { createStaffUser, fiscalPeriods, fiscalYears } from '@bos/db';
import { bsPeriodsOf } from '@bos/locale';
import { ForbiddenException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { vi } from 'vitest';

import { AuditService } from '../../../../platform/audit/audit.service';
import { can } from '../../../../platform/authz/can';
import type { Principal } from '../../../../platform/authz/principal';
import { systemActor, withTx, type Actor } from '../../../../platform/db/tx';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { EventsService } from '../../../../platform/events/events.service';
import { MoneyService } from '../../../../platform/settings/money.service';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import type { LoaderHarness, World } from '../../../gl/loaders/test/harness';
import { PayoutReadService } from '../../../payouts/payout-read.service';
import { PayoutsService } from '../../../payouts/payouts.service';
import { TaxAuthorityPayeeHandler } from '../tax-authority-payee.handler';
import {
  TaxPaymentDocumentOwnerPolicy,
  TaxReturnDocumentOwnerPolicy,
  drizzleTaxReturnHeadLoader,
} from '../tax-return-owner.policy';
import { TaxReturnReader } from '../tax-return.reader';
import { TaxPaymentsService } from '../tax-payments.service';
import { TaxReturnsService } from '../tax-returns.service';

export const TAX_NOW = new Date('2026-12-20T04:00:00Z');
export const TAX_BS = bsPeriodsOf('2083/84');

export function bsOf(day: string) {
  const hit = TAX_BS.find((p) => p.start <= day && day <= p.end);
  if (hit === undefined) throw new Error(`no BS period for ${day}`);
  return hit;
}

export const TAX_ACCOUNTANT_PERMS: readonly Permission[] = [
  'tax.register.read',
  'tax.return.prepare',
];

export const TAX_FINANCE_PERMS: readonly Permission[] = [
  'tax.register.read',
  'tax.return.prepare',
  'tax.return.file',
  'payables.payout.record',
  'payables.payout.confirm',
];

export const TAX_READER_PERMS: readonly Permission[] = ['tax.register.read'];

export interface TaxPeriodRow {
  id: string;
  periodNo: number;
  name: string;
  startDate: string;
  endDate: string;
}

export interface TaxWorld {
  w: World;
  periods: TaxPeriodRow[];
  accountant1: string;
  finance1: string;
  finance2: string;
  reader1: string;
}

export function principalFor(w: World, userId: string, perms: readonly Permission[]): Principal {
  return {
    userId,
    zitadelUserId: `z-${userId}`,
    ...w.scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: w.idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: new Map(perms.map((p) => [p, 'all' as const])),
  };
}

export function callerFor(
  w: World,
  userId: string,
  perms: readonly Permission[],
  correlationId = 'tax-returns-test',
) {
  return {
    current: () => ({
      scope: w.scope,
      actor: {
        kind: 'user' as const,
        id: userId,
        correlationId,
      } satisfies Actor,
      principal: principalFor(w, userId, perms),
    }),
  };
}

export function authzFor(w: World, userId: string, perms: readonly Permission[]) {
  const principal = principalFor(w, userId, perms);
  return {
    assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
      const d = can(principal, action, ref);
      if (!d.allowed) {
        throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
      }
    },
  };
}

export const quietNotify = () => ({
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
});

export function createTaxReturnsHelpers(
  getHarness: () => LoaderHarness,
  correlationId = 'tax-returns-test',
) {
  async function seedYear(w: World): Promise<TaxPeriodRow[]> {
    const h = getHarness();
    return withTx(h.db, w.scope, systemActor('test'), async (tx) => {
      const [year] = await tx
        .insert(fiscalYears)
        .values({
          ...w.scope,
          label: '2083/84',
          startDate: TAX_BS[0]!.start,
          endDate: TAX_BS[11]!.end,
        })
        .returning({ id: fiscalYears.id });
      const rows = await tx
        .insert(fiscalPeriods)
        .values(
          TAX_BS.map((p) => ({
            ...w.scope,
            fiscalYearId: year!.id,
            periodNo: p.periodNo,
            bsYear: p.bsYear,
            bsMonth: p.bsMonth,
            name: p.name,
            startDate: p.start,
            endDate: p.end,
          })),
        )
        .returning({
          id: fiscalPeriods.id,
          periodNo: fiscalPeriods.periodNo,
          name: fiscalPeriods.name,
          startDate: fiscalPeriods.startDate,
          endDate: fiscalPeriods.endDate,
        });
      return rows.sort((a, b) => a.periodNo - b.periodNo);
    });
  }

  async function openWorld(options: { books?: boolean } = {}): Promise<TaxWorld> {
    const h = getHarness();
    const w = await h.newWorld();
    if (options.books !== false) await h.seedBooks(w);
    const periods = await seedYear(w);
    const staff = async (role: 'accountant' | 'finance') =>
      (
        await createStaffUser(h.appPool, {
          ...w.scope,
          idpOrgId: w.idpOrgId,
          roleKeys: [role],
        })
      ).userId;
    return {
      w,
      periods,
      accountant1: await staff('accountant'),
      finance1: await staff('finance'),
      finance2: await staff('finance'),
      reader1: await staff('accountant'),
    };
  }

  function returnsAs(
    w: World,
    userId: string,
    perms: readonly Permission[] = TAX_FINANCE_PERMS,
    clock = TAX_NOW,
  ): TaxReturnsService {
    const h = getHarness();
    return new TaxReturnsService(
      h.db,
      new AuditService(h.db),
      callerFor(w, userId, perms, correlationId),
      new TaxReturnReader(),
      h.ledger,
      h.poster,
      () => clock,
    );
  }

  function documentsFor(w: World, userId: string, perms: readonly Permission[]): DocumentsService {
    const h = getHarness();
    const audit = new AuditService(h.db);
    const documents = new DocumentsService(
      h.db,
      {} as never,
      {} as never,
      {} as never,
      authzFor(w, userId, perms),
      audit,
    );
    documents.registerOwner(new TaxReturnDocumentOwnerPolicy(drizzleTaxReturnHeadLoader(h.db)));
    documents.registerOwner(new TaxPaymentDocumentOwnerPolicy());
    return documents;
  }

  function payoutsAs(
    w: World,
    userId: string,
    perms: readonly Permission[] = TAX_FINANCE_PERMS,
    clock = TAX_NOW,
    read?: PayoutReadService,
  ): PayoutsService {
    const h = getHarness();
    const caller = callerFor(w, userId, perms, correlationId);
    const audit = new AuditService(h.db);
    const documents = documentsFor(w, userId, perms);
    const readService = read ?? new PayoutReadService(h.db);
    const payouts = new PayoutsService(
      h.db,
      audit,
      authzFor(w, userId, perms) as never,
      caller,
      documents,
      new EventsService(),
      h.ledger,
      new MoneyService(h.db, { get: () => Promise.resolve(7) } as never),
      quietNotify() as never,
      new NumberingService(),
      readService,
    );
    payouts.registerPayeeHandler(new TaxAuthorityPayeeHandler(h.ledger, () => clock));
    return payouts;
  }

  function paymentsAs(
    w: World,
    userId: string,
    perms: readonly Permission[] = TAX_FINANCE_PERMS,
    clock = TAX_NOW,
  ): TaxPaymentsService {
    const h = getHarness();
    const caller = callerFor(w, userId, perms, correlationId);
    const audit = new AuditService(h.db);
    const documents = documentsFor(w, userId, perms);
    const read = new PayoutReadService(h.db);
    const payouts = payoutsAs(w, userId, perms, clock, read);
    return new TaxPaymentsService(
      h.db,
      audit,
      caller,
      documents,
      quietNotify() as never,
      payouts,
      read,
      new TaxReturnReader(),
    );
  }

  async function setFiling(w: World, on: boolean): Promise<void> {
    const h = getHarness();
    await withTx(h.db, w.scope, systemActor('test'), async (tx) => {
      await tx.execute(sql`
        INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
        SELECT ${w.scope.tenantId}::uuid, ${w.scope.organizationId}::uuid, 'tax.vat_filing_enabled',
               coalesce(max(version), 0) + 1, ${JSON.stringify(on)}::jsonb
          FROM app.settings
         WHERE tenant_id = ${w.scope.tenantId}::uuid
           AND organization_id = ${w.scope.organizationId}::uuid
           AND key = 'tax.vat_filing_enabled'`);
    });
  }

  async function setTaxPeriod(
    w: World,
    table: 'invoices' | 'vendor_bills',
    id: string,
    day: string,
  ): Promise<void> {
    const h = getHarness();
    if (table === 'vendor_bills') {
      await withTx(h.db, w.scope, systemActor('test'), (tx) =>
        tx.execute(
          sql`UPDATE app.vendor_bills SET tax_period_date = ${day}::date WHERE id = ${id}::uuid`,
        ),
      );
      return;
    }
    const client = await h.ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
                set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'system:tax-test', true),
                set_config('bos.correlation_id', 'tax-test-0001', true)`,
        [w.scope.tenantId, w.scope.organizationId],
      );
      await client.query(`ALTER TABLE app.invoices DISABLE TRIGGER "invoices_guard"`);
      await client.query(`UPDATE app.invoices SET tax_period_date = $1::date WHERE id = $2::uuid`, [
        day,
        id,
      ]);
      await client.query('COMMIT');
      await client.query(`ALTER TABLE app.invoices ENABLE TRIGGER "invoices_guard"`);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      await client
        .query(`ALTER TABLE app.invoices ENABLE TRIGGER "invoices_guard"`)
        .catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function proofDoc(
    w: World,
    ownerType: string,
    ownerId: string,
    status: 'clean' | 'quarantined' = 'clean',
    filename = 'proof.pdf',
  ): Promise<string> {
    const h = getHarness();
    return withTx(h.db, w.scope, systemActor('test'), async (tx) => {
      const doc = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${w.scope.tenantId}::uuid, ${w.scope.organizationId}::uuid, ${ownerType}, ${ownerId}::uuid)
        RETURNING id`);
      const id = doc.rows[0]!.id;
      await tx.execute(sql`
        INSERT INTO app.document_versions
          (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes,
           storage_key, status)
        VALUES (${w.scope.tenantId}::uuid, ${w.scope.organizationId}::uuid, ${id}::uuid, 1,
                ${filename}, 'application/pdf', 1024, ${`${w.scope.tenantId}/${randomUUID()}`}, ${status})`);
      return id;
    });
  }

  async function auditActions(entityId: string): Promise<string[]> {
    const { rows } = await getHarness().ownerPool.query<{ action: string }>(
      'SELECT action FROM audit.audit_events WHERE entity_id = $1 ORDER BY id',
      [entityId],
    );
    return rows.map((r) => r.action);
  }

  async function auditMeta(entityId: string, action: string): Promise<Record<string, unknown>> {
    const { rows } = await getHarness().ownerPool.query<{ meta: Record<string, unknown> | null }>(
      'SELECT meta FROM audit.audit_events WHERE entity_id = $1 AND action = $2 ORDER BY id DESC LIMIT 1',
      [entityId, action],
    );
    return rows[0]?.meta ?? {};
  }

  return {
    seedYear,
    openWorld,
    returnsAs,
    documentsFor,
    payoutsAs,
    paymentsAs,
    setFiling,
    setTaxPeriod,
    proofDoc,
    auditActions,
    auditMeta,
  };
}
