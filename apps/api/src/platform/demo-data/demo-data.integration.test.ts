import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import {
  createCostCenter,
  createDb,
  createDepartment,
  createStaffUser,
  createTenantWithEntity,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { PoolClient } from 'pg';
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

import { seedDemoMilestones, seedDemoPurchaseRequests } from '../../../test/demo-data/lanes';
import { seedDemoConnection, seedDemoWebhook } from '../../../test/demo-data/integrations';
import { PURCHASE_REQUEST_WORKFLOW_SPEC } from '../../modules/procurement/requests/purchase-request.rules';
import { type CoreConfig, FieldKeyring } from '../config/config';
import { IntegrationSecrets } from '../integrations/integration-secrets';
import { WebhookSecretBox } from '../webhooks/webhooks.secret';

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
let departmentId = '';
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
  departmentId = (await createDepartment(owner, { tenantId, organizationId })).departmentId;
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
    await client.query(
      `UPDATE app.departments SET head_user_id = $1 WHERE id = $2 AND tenant_id = $3`,
      [users['founder'], departmentId, tenantId],
    );
    await client.query(
      `UPDATE app.user_entities SET department_id = $1 WHERE tenant_id = $2 AND organization_id = $3`,
      [departmentId, tenantId, organizationId],
    );
    await client.query(
      `INSERT INTO app.user_roles (tenant_id, user_id, role_key)
       VALUES ($1, $2, 'operations_officer') ON CONFLICT DO NOTHING`,
      [tenantId, users['finance2']],
    );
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
    const prDefId = randomUUID();
    const prVerId = randomUUID();
    await client.query(
      `INSERT INTO app.workflow_definitions (id, tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, $3, 'purchase_request', 'Purchase request approval', 'purchase_request')`,
      [prDefId, tenantId, organizationId],
    );
    await client.query(
      `INSERT INTO app.workflow_versions
         (id, tenant_id, organization_id, definition_id, version, status, spec, published_at, published_by, created_by)
       VALUES ($1, $2, $3, $4, 1, 'published', $5::jsonb, now(), $6, $6)`,
      [
        prVerId,
        tenantId,
        organizationId,
        prDefId,
        JSON.stringify(PURCHASE_REQUEST_WORKFLOW_SPEC),
        users['founder'],
      ],
    );
    await client.query(
      `UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2 AND tenant_id = $3`,
      [prVerId, prDefId, tenantId],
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

async function setupWrite<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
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
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

describe('lane history (R-26)', () => {
  it('twelve submitted purchase requests land in six months, once', async () => {
    const target = await resolveDemoTarget(owner);
    await seedDemoLeads(owner, target);
    await seedDemoInvoices(handle, target);
    await createCostCenter(owner, { tenantId, organizationId });
    expect(await seedDemoPurchaseRequests(handle, target)).toBe(12);
    const rows = await owner.query<{ justification: string; status: string; month: string }>(
      `SELECT justification, status, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month
       FROM app.purchase_requests
       WHERE tenant_id = $1 AND organization_id = $2 AND justification LIKE 'Demo history purchase %'
       ORDER BY justification`,
      [tenantId, organizationId],
    );
    expect(rows.rowCount).toBe(12);
    const justifications = rows.rows.map((row) => row.justification);
    for (let i = 0; i < 12; i += 1) {
      expect(justifications).toContain(`Demo history purchase ${i + 1}`);
      expect(rows.rows[i]?.status).toBe('submitted');
    }
    expect(new Set(rows.rows.map((row) => row.month)).size).toBeGreaterThanOrEqual(6);
    expect(await seedDemoPurchaseRequests(handle, target)).toBe(0);
  });

  it("six demo milestones, one due per month, on the customer's project", async () => {
    const target = await resolveDemoTarget(owner);
    expect(await seedDemoMilestones(handle, target)).toBe(0);
    const projectId = randomUUID();
    await setupWrite(async (client) => {
      await client.query(
        `INSERT INTO app.projects
           (id, tenant_id, organization_id, code, name, status, origin, type, customer_party_id,
            project_manager_user_id, created_by, manual_reason)
         VALUES ($1, $2, $3, 'DEMO-PROJ', 'Demo project', 'draft', 'manual', 'service', $4, $5, $5, 'Demo history project')`,
        [projectId, tenantId, organizationId, target.customers.dev, users['founder']],
      );
    });
    expect(await seedDemoMilestones(handle, target)).toBe(6);
    expect(await seedDemoMilestones(handle, target)).toBe(0);
    const rows = await owner.query<{ title: string; month: string }>(
      `SELECT title, to_char(due_date, 'YYYY-MM') AS month
       FROM app.project_milestones
       WHERE tenant_id = $1 AND organization_id = $2 AND project_id = $3
       ORDER BY title`,
      [tenantId, organizationId, projectId],
    );
    expect(rows.rows.map((row) => row.title)).toEqual([
      'Demo milestone 1',
      'Demo milestone 2',
      'Demo milestone 3',
      'Demo milestone 4',
      'Demo milestone 5',
      'Demo milestone 6',
    ]);
    expect(new Set(rows.rows.map((row) => row.month)).size).toBe(6);
  });

  it('the history invoices post on their back-dated days', async () => {
    const target = await resolveDemoTarget(owner);
    await seedDemoInvoices(handle, target);
    const rows = await owner.query<{ month: string }>(
      `SELECT DISTINCT to_char(coalesce(p.accounting_date, (p.created_at AT TIME ZONE 'Asia/Kathmandu')::date), 'YYYY-MM') AS month
       FROM app.posting_events p
       JOIN app.invoices i ON i.tenant_id = p.tenant_id AND i.organization_id = p.organization_id AND i.id = p.source_id
       WHERE p.tenant_id = $1 AND p.organization_id = $2 AND p.event = 'invoice_issued'
         AND p.source_type = 'tax_invoice' AND i.manual_reason LIKE 'Demo history sale %'`,
      [tenantId, organizationId],
    );
    expect(rows.rows.length).toBeGreaterThanOrEqual(6);
    expect(new Set(rows.rows.map((row) => row.month)).size).toBeGreaterThanOrEqual(6);
  });
});

describe('integration demo rows', () => {
  it('a webhook with one dead delivery whose secret opens', async () => {
    const target = await resolveDemoTarget(owner);
    await seedDemoInvoices(handle, target);
    await seedDemoWebhook(owner, target, config);
    const subs = await owner.query<{
      id: string;
      name: string;
      status: string;
      event_types: string[];
      secret_ciphertext: Buffer;
    }>(
      `SELECT id, name, status, event_types, secret_ciphertext
       FROM app.webhook_subscriptions
       WHERE tenant_id = $1 AND name = 'Order system (demo)'`,
      [tenantId],
    );
    expect(subs.rowCount).toBe(1);
    const subscription = subs.rows[0]!;
    expect(subscription.name).toBe('Order system (demo)');
    expect(subscription.status).toBe('active');
    expect(subscription.event_types).toEqual(['approval.decided']);
    const opened = new WebhookSecretBox(config).open(
      subscription.id,
      subscription.secret_ciphertext,
    );
    expect(opened).toMatch(/^[0-9a-f]{64}$/);
    const deliveries = await owner.query<{
      event_id: string;
      subscription_id: string;
      status: string;
      attempts: number;
      event_type: string;
    }>(
      `SELECT d.event_id, d.subscription_id, d.status, d.attempts, e.type AS event_type
       FROM app.webhook_deliveries d
       JOIN app.domain_events e
         ON e.tenant_id = d.tenant_id
        AND e.organization_id = d.organization_id
        AND e.id = d.event_id
       WHERE d.tenant_id = $1 AND d.subscription_id = $2`,
      [tenantId, subscription.id],
    );
    expect(deliveries.rowCount).toBe(1);
    expect(deliveries.rows[0]).toMatchObject({
      subscription_id: subscription.id,
      status: 'dead',
      attempts: 5,
      event_type: 'approval.decided',
    });
  });

  it('a second run keeps the secret and adds no delivery', async () => {
    const target = await resolveDemoTarget(owner);
    await seedDemoInvoices(handle, target);
    await seedDemoWebhook(owner, target, config);
    const subs = await owner.query<{ id: string; secret_ciphertext: Buffer }>(
      `SELECT id, secret_ciphertext FROM app.webhook_subscriptions
       WHERE tenant_id = $1 AND name = 'Order system (demo)'`,
      [tenantId],
    );
    const subscription = subs.rows[0]!;
    await setupWrite(async (client) => {
      await client.query(
        `INSERT INTO app.domain_events
           (id, tenant_id, organization_id, type, entity_type, entity_id, payload, actor_kind, actor_id, correlation_id, occurred_at)
         VALUES ($1, $2, $3, 'approval.decided', 'approval_request', $4, '{}'::jsonb, 'system', 'test-setup', 'test-setup', now() + interval '1 hour')`,
        [randomUUID(), tenantId, organizationId, randomUUID()],
      );
    });
    expect(await seedDemoWebhook(owner, target, config)).toBe(0);
    const after = await owner.query<{ secret_ciphertext: Buffer }>(
      'SELECT secret_ciphertext FROM app.webhook_subscriptions WHERE id = $1 AND tenant_id = $2',
      [subscription.id, tenantId],
    );
    expect(after.rows[0]?.secret_ciphertext.equals(subscription.secret_ciphertext)).toBe(true);
    const count = await owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.webhook_deliveries WHERE tenant_id = $1 AND subscription_id = $2',
      [tenantId, subscription.id],
    );
    expect(count.rows[0]?.n).toBe(1);
  });

  it('an active echo connection with one dead call that can be retried', async () => {
    const target = await resolveDemoTarget(owner);
    await seedDemoConnection(owner, target, config);
    const connections = await owner.query<{
      id: string;
      adapter_key: string;
      name: string;
      status: string;
      credentials_ciphertext: Buffer | null;
    }>(
      `SELECT id, adapter_key, name, status, credentials_ciphertext
       FROM app.integration_connections
       WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(connections.rowCount).toBe(1);
    const connection = connections.rows[0]!;
    expect(connection).toMatchObject({
      name: 'Echo test connection',
      adapter_key: 'echo',
      status: 'active',
    });
    const credentials = new IntegrationSecrets(config).openCredentials(
      connection.id,
      connection.credentials_ciphertext!,
    );
    expect(credentials).toEqual({ secret: expect.stringMatching(/^[0-9a-f]{32}$/) });
    const calls = await owner.query<{ status: string; request_summary: unknown }>(
      `SELECT status, request_summary
       FROM app.integration_calls
       WHERE tenant_id = $1 AND connection_id = $2`,
      [tenantId, connection.id],
    );
    expect(calls.rowCount).toBe(1);
    expect(calls.rows[0]).toEqual({
      status: 'dead',
      request_summary: { keys: ['message', 'ref'] },
    });
    expect(await seedDemoConnection(owner, target, config)).toBe(0);
  });
});
