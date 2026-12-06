// Integration test of LeadIntakeService (C31, US-118) on a real Postgres: a website lead once per source key, owned by
// the default lead owner, and no owner when neither the setting nor a Sales head names one.
// Run: pnpm --filter @bos/api exec vitest run src/modules/leads/lead-intake.integration.test.ts
import 'reflect-metadata';

import type { LeadIngestBody } from '@bos/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { systemActor, withTx } from '../../platform/db/tx';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { LeadIntakeService } from './lead-intake.service';
import { startHarness, type Harness } from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: Harness;

beforeAll(async () => {
  h = await startHarness({ Pool, drizzle });
});

afterAll(async () => {
  await h?.stop();
});

describe('lead intake (C31)', () => {
  it('creates a website lead once per source key, owned by the default lead owner', async () => {
    const owner = await h.member({ roles: ['sales'] });
    const settings = new SettingsService(h.db);
    const setDefault = (value: string | null) =>
      withTx(h.db, h.scopeA, systemActor('test'), (tx) =>
        settings.set(tx, 'crm.default_lead_owner', value),
      );
    await setDefault(owner);

    const svc = new LeadIntakeService(new AuditService(h.db), new NumberingService(), h.notify);
    const actor = systemActor('public-api');
    const intake = (body: LeadIngestBody) =>
      withTx(h.db, h.scopeA, actor, (tx) => svc.intake(tx, h.scopeA, actor, body));
    const leadCount = async () =>
      Number(
        (
          (await h.ownerPool.query('SELECT count(*) AS n FROM app.leads WHERE tenant_id = $1', [
            h.scopeA.tenantId,
          ])) as { rows: { n: string }[] }
        ).rows[0]!.n,
      );
    const leadRow = async (id: string) =>
      (
        (await h.ownerPool.query(
          `SELECT number, source, stage, owner_user_id, email_norm, source_key FROM app.leads WHERE id = $1`,
          [id],
        )) as {
          rows: {
            number: string;
            source: string;
            stage: string;
            owner_user_id: string | null;
            email_norm: string | null;
            source_key: string | null;
          }[];
        }
      ).rows[0]!;

    const body: LeadIngestBody = {
      companyName: 'Acme Traders',
      contactName: 'Ram',
      email: 'Ram@Acme.com',
      externalRef: 'web-123',
    };
    const first = await intake(body);
    expect(first.created).toBe(true);
    const lead = await leadRow(first.leadId);
    expect(lead).toMatchObject({
      source: 'website',
      stage: 'new',
      owner_user_id: owner,
      email_norm: 'ram@acme.com',
      source_key: 'web-123',
    });
    expect(lead.number).toMatch(/^LD-/);
    expect((await h.auditOf(first.leadId)).filter((e) => e.action === 'lead.intake')).toHaveLength(
      1,
    );

    const count = await leadCount();
    expect(await intake(body)).toEqual({ leadId: first.leadId, created: false });
    expect(await leadCount()).toBe(count);

    const { externalRef: _ref, ...noRef } = body;
    const one = await intake(noRef);
    const two = await intake(noRef);
    expect(one.created && two.created).toBe(true);
    expect(one.leadId).not.toBe(two.leadId);
    expect(await leadCount()).toBe(count + 2);

    await setDefault(null);
    const unowned = await intake({ ...body, externalRef: 'web-124' });
    expect((await leadRow(unowned.leadId)).owner_user_id).toBeNull();
  });
});
