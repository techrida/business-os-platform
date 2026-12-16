import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { LeadIngestBody } from '@bos/contracts';
import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { systemActor, type Actor, withTx } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { LeadIntakeService } from '../lead-intake.service';
import { startHarness, type Harness } from '../test/harness';
import { PublicLeadsCaller, type PublicLeadCaller } from './public-leads.caller';
import { PublicLeadsService } from './public-leads.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: Harness;
let owner: string;
let machineUserId: string;
let machineActor: Actor;
let machinePrincipal: ReturnType<Harness['caller']['current']>['principal'];
let personPrincipal: ReturnType<Harness['caller']['current']>['principal'];
let current: PublicLeadCaller;
let caller: PublicLeadsCaller;
let svc: PublicLeadsService;
let nudge: MockInstance<Harness['notify']['nudge']>;

const bodyOf = (suffix: string): LeadIngestBody => ({
  companyName: `Acme ${suffix}`,
  contactName: 'Ram',
  email: `ram-${suffix}@acme.test`,
});

async function countLeads(query: string, value: string): Promise<number> {
  const result = (await h.ownerPool.query(query, [value])) as { rows: { n: string }[] };
  return Number(result.rows[0]?.n ?? 0);
}

beforeAll(async () => {
  h = await startHarness({ Pool, drizzle });
  owner = await h.member({ roles: ['sales'] });
  const settings = new SettingsService(h.db);
  await withTx(h.db, h.scopeA, systemActor('test'), (tx) =>
    settings.set(tx, 'crm.default_lead_owner', owner),
  );
  machineUserId = await h.member({ roles: [] });
  machineActor = { kind: 'machine', id: machineUserId, correlationId: 'test-corr' };
  const base = h.caller.current().principal;
  machinePrincipal = {
    ...base,
    userId: machineUserId,
    roles: [],
    grants: new Map(),
    machine: { apiClientId: randomUUID(), permissionKeys: ['crm.lead.write'] },
  };
  personPrincipal = { ...base };
  current = {
    scope: h.scopeA,
    actor: machineActor,
    principal: machinePrincipal,
  };
  caller = {
    current: vi.fn(() => current),
  };
  nudge = vi.spyOn(h.notify, 'nudge');
  const intake = new LeadIntakeService(new AuditService(h.db), new NumberingService(), h.notify);
  svc = new PublicLeadsService(h.db, intake, h.notify, caller);
});

beforeEach(() => {
  current = { scope: h.scopeA, actor: machineActor, principal: machinePrincipal };
  nudge.mockClear();
});

afterAll(async () => {
  await h?.stop();
});

describe('public lead service (X-S11)', () => {
  it('I1 an API client creates a website lead, audited as machine, and the owner is nudged after commit', async () => {
    const result = await svc.create('k-1', bodyOf('i1'));
    expect(result).toMatchObject({ created: true });

    const lead = (await h.ownerPool.query(
      'SELECT source, stage, owner_user_id, created_by_user_id FROM app.leads WHERE id = $1',
      [result.id],
    )) as {
      rows: {
        source: string;
        stage: string;
        owner_user_id: string | null;
        created_by_user_id: string | null;
      }[];
    };
    expect(lead.rows[0]).toMatchObject({
      source: 'website',
      stage: 'new',
      owner_user_id: owner,
      created_by_user_id: null,
    });

    const audit = (await h.ownerPool.query(
      "SELECT actor_kind, actor_id FROM audit.audit_events WHERE entity_id = $1 AND action = 'lead.intake'",
      [result.id],
    )) as { rows: { actor_kind: string; actor_id: string }[] };
    expect(audit.rows).toEqual([{ actor_kind: 'machine', actor_id: machineUserId }]);
    expect(nudge).toHaveBeenCalledOnce();
  });

  it('I2 the same key and body replays the first answer without a second lead or nudge', async () => {
    const body = bodyOf('i2');
    const first = await svc.create('k-2', body);
    nudge.mockClear();

    await expect(svc.create('k-2', body)).resolves.toEqual(first);
    expect(
      await countLeads('SELECT count(*) AS n FROM app.leads WHERE company_name = $1', 'Acme i2'),
    ).toBe(1);
    expect(nudge).not.toHaveBeenCalled();
  });

  it('I3 the same key with another body is 422', async () => {
    await svc.create('k-3', bodyOf('i3'));

    await expect(svc.create('k-3', bodyOf('i3b'))).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(
      await countLeads('SELECT count(*) AS n FROM app.leads WHERE company_name = $1', 'Acme i3b'),
    ).toBe(0);
  });

  it("I4 a new key with a known externalRef answers created false and the first lead's id", async () => {
    const body = { ...bodyOf('i4'), externalRef: 'web-i4' };
    const first = await svc.create('k-4a', body);
    nudge.mockClear();

    await expect(svc.create('k-4b', body)).resolves.toEqual({ id: first.id, created: false });
    expect(
      await countLeads('SELECT count(*) AS n FROM app.leads WHERE source_key = $1', 'web-i4'),
    ).toBe(1);
    expect(nudge).not.toHaveBeenCalled();
  });

  it('I5 a person, not an API client, is refused', async () => {
    current = {
      scope: h.scopeA,
      actor: { kind: 'user', id: machineUserId, correlationId: 'test-corr' },
      principal: personPrincipal,
    };

    const refused = svc.create('k-5', bodyOf('i5'));
    await expect(refused).rejects.toBeInstanceOf(ForbiddenException);
    await expect(refused).rejects.toMatchObject({ response: { reason: 'no_permission' } });
    expect(
      await countLeads('SELECT count(*) AS n FROM app.leads WHERE company_name = $1', 'Acme i5'),
    ).toBe(0);
  });

  it('I6 two requests at once with the same new externalRef record one lead', async () => {
    const body = { ...bodyOf('i6'), externalRef: 'web-i6' };
    const results = await Promise.allSettled([svc.create('k-6a', body), svc.create('k-6b', body)]);
    const fulfilled = results.filter(
      (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof svc.create>>> =>
        result.status === 'fulfilled',
    );
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    const created = fulfilled.filter((result) => result.value.created);
    const replayed = fulfilled.filter((result) => !result.value.created);

    expect(created).toHaveLength(1);
    expect(fulfilled.length + rejected.length).toBe(2);
    if (rejected.length > 0) {
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toBeInstanceOf(ConflictException);
      expect((rejected[0]?.reason as Error).message).toBe(
        'This submission is being recorded already.',
      );
    } else {
      expect(replayed).toHaveLength(1);
      expect(replayed[0]?.value.id).toBe(created[0]?.value.id);
    }
    expect(
      await countLeads('SELECT count(*) AS n FROM app.leads WHERE source_key = $1', 'web-i6'),
    ).toBe(1);
  });
});
