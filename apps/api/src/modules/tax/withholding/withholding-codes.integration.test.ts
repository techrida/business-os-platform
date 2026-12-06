// Integration tests of the withholding code editor (P7 unit F20) on a real database: add, change and retire a code,
// the overlap and in-use refusals, the stale version, and the Idempotency-Key replay. Needs Docker. Every test uses
// its own code string, since they share one tenant. Today is pinned to 2026-11-09.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createParty } from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import { systemActor, withTx } from '../../../platform/db/tx';
import { startHarness, type Harness } from '../../leads/test/harness';
import { WithholdingCodesService } from './withholding-codes.service';

vi.setConfig({ testTimeout: 60000, hookTimeout: 180000 });

class PinnedService extends WithholdingCodesService {
  protected override today(): string {
    return '2026-11-09';
  }
}

let h: Harness;
let audit: AuditService;
let service: PinnedService;

const body = (code: string, rateBp = 1000, effectiveFrom = '2026-11-09') => ({
  code,
  name: `Code ${code}`,
  appliesTo: 'payable' as const,
  rateBp,
  effectiveFrom,
});

/** A submitted receipt that names the code: a use of it. */
async function paymentWith(codeId: string): Promise<void> {
  const party = await createParty(h.appPool as unknown as Parameters<typeof createParty>[0], {
    tenantId: h.tenantId,
    kind: 'customer',
    organizationId: h.scopeA.organizationId,
  });
  await withTx(h.db, h.scopeA, systemActor('test'), (tx) =>
    tx.execute(sql`
      INSERT INTO app.payments (tenant_id, organization_id, customer_party_id, status, method, currency, amount,
                                tds_withheld, withholding_code_id, received_on, submitted_by, channel)
      VALUES (${h.tenantId}, ${h.scopeA.organizationId}, ${party.partyId}, 'submitted', 'bank_transfer', 'NPR',
              '1000.00', '20.00', ${codeId}, '2026-11-09', ${h.users.boss}, 'staff')`),
  );
}

async function actions(entityId: string): Promise<string[]> {
  const events = await audit.list(h.scopeA, { entityId, limit: 20 });
  return events.map((event) => event.action);
}

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a refusal');
    },
    (error: unknown) => error as { getResponse?: () => unknown },
  );

beforeAll(async () => {
  h = await startHarness({ Pool, drizzle });
  audit = new AuditService(h.db);
  service = new PinnedService(
    h.db,
    {
      current: () => ({
        scope: h.scopeA,
        actor: systemActor('test'),
        principal: { orgKind: 'staff', status: 'active' } as Principal,
      }),
    },
    { assert: () => undefined } as unknown as AuthzService,
    audit,
  );
});
afterAll(async () => {
  await h?.stop();
});

describe('withholding code editor', () => {
  it('adds a code and lists it with its flags', async () => {
    const created = await service.create(body('W1-RENT'), randomUUID());
    expect(created).toMatchObject({ code: 'W1-RENT', version: 1, isExample: false, inUse: false });
    expect((await service.listAll()).map((row) => row.id)).toContain(created.id);
    expect(await actions(created.id)).toContain('tax.withholding_code.created');
  });

  it('marks a new 0% code as an example', async () => {
    const created = await service.create(body('W2-ZERO', 0), randomUUID());
    expect(created.isExample).toBe(true);
  });

  it('refuses a period that overlaps one of the same code', async () => {
    const first = await service.create(body('W3-RENT'), randomUUID());
    const error = await rejection(
      service.create(body('W3-RENT', 1000, '2026-12-01'), randomUUID()),
    );
    expect(error.getResponse?.()).toMatchObject({
      code: 'withholding_code_taken',
      details: { code: 'W3-RENT' },
    });
    const retired = await service.retire(first.id, { expectedVersion: 1 }, randomUUID());
    expect(retired.effectiveTo).toBe('2026-11-10');
    await expect(
      service.create(body('W3-RENT', 1000, '2026-11-10'), randomUUID()),
    ).resolves.toMatchObject({ code: 'W3-RENT', effectiveFrom: '2026-11-10' });
  });

  it('refuses a start date before today', async () => {
    await expect(
      service.create(body('W4-RENT', 1000, '2026-11-08'), randomUUID()),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('changes the rate of a code no document uses, and keeps its example flag', async () => {
    const created = await service.create(body('W5-SVC', 0), randomUUID());
    const changed = await service.update(
      created.id,
      { expectedVersion: 1, rateBp: 150 },
      randomUUID(),
    );
    expect(changed).toMatchObject({ rateBp: 150, version: 2, isExample: true });
  });

  it('refuses a rate change once a document uses the code, and allows a new name', async () => {
    const created = await service.create(body('W6-SVC', 150), randomUUID());
    await paymentWith(created.id);
    const error = await rejection(
      service.update(created.id, { expectedVersion: 1, rateBp: 200 }, randomUUID()),
    );
    expect(error.getResponse?.()).toMatchObject({ code: 'withholding_code_in_use' });
    await expect(
      service.update(
        created.id,
        { expectedVersion: 1, name: 'TDS on services (old)' },
        randomUUID(),
      ),
    ).resolves.toMatchObject({ name: 'TDS on services (old)', inUse: true });
    const listed = (await service.listAll()).find((row) => row.id === created.id);
    expect(listed?.inUse).toBe(true);
  });

  it('refuses a start date on or after the end of a retired period with 400', async () => {
    const created = await service.create(body('W10-SVC'), randomUUID());
    await service.retire(created.id, { expectedVersion: 1 }, randomUUID());
    await expect(
      service.update(
        created.id,
        { expectedVersion: 2, effectiveFrom: '2026-11-10' },
        randomUUID(),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a stale version', async () => {
    const created = await service.create(body('W7-SVC'), randomUUID());
    const error = await rejection(
      service.update(created.id, { expectedVersion: 5, name: 'X' }, randomUUID()),
    );
    expect(error.getResponse?.()).toMatchObject({ code: 'conflict' });
  });

  it('retires a code from tomorrow and refuses to retire it twice', async () => {
    const created = await service.create(body('W8-SVC'), randomUUID());
    const retired = await service.retire(created.id, { expectedVersion: 1 }, randomUUID());
    expect(retired.effectiveTo).toBe('2026-11-10');
    expect(await actions(created.id)).toContain('tax.withholding_code.retired');
    const again = await rejection(service.retire(created.id, { expectedVersion: 2 }, randomUUID()));
    expect(again.getResponse?.()).toMatchObject({ code: 'invalid_transition' });

    const later = await service.create(body('W8-LATER', 1000, '2026-12-01'), randomUUID());
    const notStarted = await rejection(
      service.retire(later.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(notStarted.getResponse?.()).toMatchObject({ code: 'invalid_transition' });
  });

  it('replays the same Idempotency-Key and does not write twice', async () => {
    const first = await service.create(body('W9-RENT'), 'key-1');
    const second = await service.create(body('W9-RENT'), 'key-1');
    expect(second.id).toBe(first.id);
    expect((await service.listAll()).filter((row) => row.code === 'W9-RENT')).toHaveLength(1);
  });
});
