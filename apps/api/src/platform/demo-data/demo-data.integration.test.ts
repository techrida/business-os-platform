import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import { createDb, createStaffUser, createTenantWithEntity, type DbHandle } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  assertDemoDatabase,
  resolveDemoTarget,
  type DemoTarget,
} from '../../../test/demo-data/target';
import {
  historyDate,
  HISTORY_MONTHS,
  seedDemoInvoices,
  seedDemoLeads,
} from '../../../test/demo-data/history';

import { type CoreConfig, FieldKeyring } from '../config/config';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const TAX_INVOICE_WORKFLOW_SPEC: unknown = {
  documentType: 'tax_invoice',
  steps: [],
  rules: [
    {
      id: 'manual-invoice',
      when: { field: 'fromSchedule', op: 'eq', value: false },
      add: {
        id: 'accountant',
        kind: 'role',
        role: 'accountant',
        reason: 'Accountant checks a manual tax invoice',
      },
      position: 'end',
      reason: 'Accountant check: a manual invoice, not from an approved billing schedule',
    },
    {
      id: 'finance-approves',
      when: { field: 'kind', op: 'eq', value: 'tax_invoice' },
      add: {
        id: 'finance',
        kind: 'role',
        role: 'finance',
        reason: 'Finance approves every tax invoice',
      },
      position: 'end',
      reason: 'Finance approves every tax invoice',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

let testDb: TestDatabase;
let handle: DbHandle;
let owner: DbHandle['pool'];
let tenantId = '';
let organizationId = '';
const users: Record<string, string> = {};
let config: CoreConfig;

beforeAll(async () => {
  vi.stubEnv('BOS_DEMO_SEED', '1');
  vi.stubEnv('NODE_ENV', 'test');
  testDb = await createTestDatabase();
  handle = createDb(testDb.ownerUrl, { max: 5 });
  owner = handle.pool;
  const t = await createTenantWithEntity(owner);
  tenantId = t.tenantId;
  organizationId = t.organizationId;
  for (const [key, role] of [
    ['founder', 'founder'],
    ['sales', 'sales'],
    ['accountant', 'accountant'],
    ['finance', 'finance'],
    ['finance2', 'finance'],
  ] as const) {
    const { userId } = await createStaffUser(owner, {
      tenantId,
      organizationId,
      idpOrgId: t.idpOrgId,
      roleKeys: [role],
    });
    users[key] = userId;
  }
  const client = await owner.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('bos.tenant_id', $1, true), set_config('bos.organization_id', $2, true),
              set_config('bos.actor_kind', 'system', true), set_config('bos.actor_id', 'test-setup', true),
              set_config('bos.correlation_id', 'test-setup', true), set_config('bos.ip', '', true),
              set_config('bos.user_agent', '', true)`,
      [tenantId, organizationId],
    );
    for (const key of Object.keys(users)) {
      await client.query('UPDATE app.users SET email = $1 WHERE tenant_id = $2 AND id = $3', [
        `${key}@dev.bos.test`,
        tenantId,
        users[key],
      ]);
    }
    const customerId = randomUUID();
    await client.query(
      `INSERT INTO app.parties (id, tenant_id, kind, code, name)
       VALUES ($1, $2, 'customer', 'CUST-DEV', 'Dev Customer Co')`,
      [customerId, tenantId],
    );
    await client.query(
      `INSERT INTO app.customers
         (id, tenant_id, number, legal_name, name_norm, relationship, owner_user_id,
          default_currency, country, address_line, address_city)
       VALUES ($1, $2, 'CUST-DEV', 'Dev Customer Co', 'dev customer', 'active', $3,
          'NPR', 'NP', 'Durbar Marg 1', 'Kathmandu')`,
      [customerId, tenantId, users['sales']],
    );
    await client.query(
      `INSERT INTO app.party_accounts (tenant_id, organization_id, party_id, owner_user_id, default_currency)
       VALUES ($1, $2, $3, $4, 'NPR')`,
      [tenantId, organizationId, customerId, users['sales']],
    );
    await client.query(
      `INSERT INTO app.tax_codes (id, tenant_id, code, name, kind, rate_bp, creditable, effective_from)
       VALUES ($1, $2, 'VAT13', 'VAT 13%', 'vat', 1300, true, '2020-01-01')`,
      [randomUUID(), tenantId],
    );
    const defId = randomUUID();
    const verId = randomUUID();
    await client.query(
      `INSERT INTO app.workflow_definitions (id, tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, $3, 'tax_invoice', 'Tax invoice approval', 'tax_invoice')`,
      [defId, tenantId, organizationId],
    );
    await client.query(
      `INSERT INTO app.workflow_versions
         (id, tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by, created_by)
       VALUES ($1, $2, $3, $4, 1, 'published', $5::jsonb, now(), $6, $6)`,
      [
        verId,
        tenantId,
        organizationId,
        defId,
        JSON.stringify(TAX_INVOICE_WORKFLOW_SPEC),
        users['founder'],
      ],
    );
    await client.query(
      `UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2 AND tenant_id = $3`,
      [verId, defId, tenantId],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const ring = new FieldKeyring('k1', 'k1', new Map([['k1', randomBytes(32)]]));
  config = { FIELD_ENC_KEYS: ring } as unknown as CoreConfig;
}, 180_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await handle?.close();
  await testDb?.drop();
}, 60_000);

describe('demo data', () => {
  it('refuses anything but a local dev database', () => {
    const good = { BOS_DEMO_SEED: '1' as const, NODE_ENV: 'development' };
    const remote = 'postgresql://u:p@db.example.com/bos';
    const local = 'postgresql://u:p@127.0.0.1:5432/bos';
    expect(() => assertDemoDatabase(remote, good)).toThrow(/BOS_DEMO_SEED=1, NODE_ENV/);
    expect(() => assertDemoDatabase(local, { NODE_ENV: 'development' })).toThrow(
      /BOS_DEMO_SEED=1, NODE_ENV/,
    );
    expect(() => assertDemoDatabase(local, { BOS_DEMO_SEED: '1', NODE_ENV: 'production' })).toThrow(
      /BOS_DEMO_SEED=1, NODE_ENV/,
    );
    expect(() => assertDemoDatabase(local, good)).not.toThrow();
  });

  it('historyDate spreads items over six months, oldest first, ending at the anchor', () => {
    const anchor = new Date('2026-12-01T00:00:00Z');
    const dates = Array.from({ length: 24 }, (_, n) => historyDate(anchor, n, 24));
    for (let i = 1; i < dates.length; i += 1) {
      expect(dates[i]!.getTime()).toBeGreaterThan(dates[i - 1]!.getTime());
    }
    const firstDays = (anchor.getTime() - dates[0]!.getTime()) / 86_400_000;
    expect(firstDays).toBeGreaterThanOrEqual(172);
    expect(firstDays).toBeLessThanOrEqual(180);
    expect(dates[23]!.getTime()).toBe(anchor.getTime());
    const months = new Set(dates.map((d) => d.toISOString().slice(0, 7)));
    expect(months.size).toBeGreaterThanOrEqual(6);
    expect(HISTORY_MONTHS).toBe(6);
  });

  it('leads and issued invoices land in at least six different months', async () => {
    const target = await resolveDemoTarget(owner);
    expect(await seedDemoLeads(owner, target)).toBe(60);
    expect(await seedDemoInvoices(handle, target)).toBe(24);
    const leads = await owner.query<{ number: string; month: string }>(
      `SELECT number, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month
       FROM app.leads
       WHERE tenant_id = $1 AND organization_id = $2 AND number LIKE 'DEMO-LD-%'
       ORDER BY number`,
      [tenantId, organizationId],
    );
    expect(leads.rowCount).toBe(60);
    const expectedNumbers = Array.from(
      { length: 60 },
      (_, index) => `DEMO-LD-${String(index + 1).padStart(3, '0')}`,
    );
    expect(leads.rows.map((row) => row.number)).toEqual(expectedNumbers);
    expect(new Set(leads.rows.map((row) => row.month)).size).toBeGreaterThanOrEqual(6);
    const invoices = await owner.query<{
      id: string;
      number: string | null;
      status: string;
      issue_date: string;
      month: string;
      approval_request_id: string | null;
    }>(
      `SELECT id, number, status, issue_date::text AS issue_date,
              to_char(issue_date, 'YYYY-MM') AS month, approval_request_id
       FROM app.invoices
       WHERE tenant_id = $1 AND organization_id = $2 AND manual_reason LIKE 'Demo history sale %'
       ORDER BY number`,
      [tenantId, organizationId],
    );
    expect(invoices.rowCount).toBe(24);
    for (const invoice of invoices.rows) {
      expect(invoice.status).toBe('issued');
      expect(invoice.number).toBeTruthy();
    }
    expect(new Set(invoices.rows.map((row) => row.month)).size).toBeGreaterThanOrEqual(6);
    const dates = invoices.rows.map((row) => row.issue_date);
    expect([...dates].sort()).toEqual(dates);
    const allowed = new Set(['demo-data', ...Object.values(users)]);
    const entityIds = [
      ...invoices.rows.map((row) => row.id),
      ...invoices.rows.flatMap((row) => (row.approval_request_id ? [row.approval_request_id] : [])),
    ];
    const events = await owner.query<{ actor_id: string }>(
      `SELECT DISTINCT actor_id
       FROM audit.audit_events
       WHERE tenant_id = $1 AND entity_id = ANY($2::text[])`,
      [tenantId, entityIds],
    );
    for (const event of events.rows) {
      expect(allowed.has(event.actor_id), event.actor_id).toBe(true);
    }
  });

  it('a second history run writes nothing', async () => {
    const target = await resolveDemoTarget(owner);
    await seedDemoLeads(owner, target);
    await seedDemoInvoices(handle, target);
    const counts = async () =>
      (
        await owner.query<Record<string, string>>(
          `SELECT
             (SELECT count(*) FROM app.leads WHERE tenant_id = $1) AS leads,
             (SELECT count(*) FROM app.invoices WHERE tenant_id = $1) AS invoices,
             (SELECT count(*) FROM app.approval_requests WHERE tenant_id = $1) AS approval_requests`,
          [tenantId],
        )
      ).rows[0];
    const before = await counts();
    expect(await seedDemoLeads(owner, target)).toBe(0);
    expect(await seedDemoInvoices(handle, target)).toBe(0);
    expect(await counts()).toEqual(before);
  });
});
