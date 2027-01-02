import { BadRequestException, ForbiddenException, PayloadTooLargeException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccessScope, Permission } from '@bos/contracts';

import type { Actor } from '../../platform/db/tx';
import {
  ActivityQueryService,
  type DiagnosticsAccess,
  type DiagnosticsViewerScope,
} from './activity-query.service';

const mocks = vi.hoisted(() => ({
  withTx: vi.fn(),
  liveGrantsOf: vi.fn(),
  auditRecord: vi.fn(),
}));

vi.mock('../../platform/db/tx', async (original) => {
  const actual = await original<typeof import('../../platform/db/tx')>();
  return {
    ...actual,
    withTx: (...args: unknown[]) => mocks.withTx(...args),
  };
});

vi.mock('../../platform/authz/live-grants', async (original) => {
  const actual = await original<typeof import('../../platform/authz/live-grants')>();
  return {
    ...actual,
    liveGrantsOf: (...args: unknown[]) => mocks.liveGrantsOf(...args),
  };
});

vi.mock('../../platform/audit/audit.service', () => ({
  AuditService: class {
    record = (...args: unknown[]) => mocks.auditRecord(...args);
  },
}));

const TENANT = '11111111-1111-4111-8111-111111111111';
const ORG = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const HUMAN_SUB = 'human-sub-1';
const NOW = 1_800_000_000_000;

interface RowInput {
  id: string;
  received_at: Date;
  detail: unknown;
}

function rawRow(over: Partial<RowInput> = {}) {
  const base = {
    id: '44444444-4444-4444-8444-444444444444',
    received_day: '2027-01-02',
    received_at: new Date(NOW - 1_000),
    occurred_at: new Date(NOW - 1_100),
    surface: 'workspace',
    service: 'workspace',
    build: 'v1',
    route: 'workspace.leads.new',
    kind: 'result',
    stage: 'success',
    result: 'success',
    source: 'pointer',
    seq: '1',
    doc_id: '55555555-5555-4555-8555-555555555555',
    tab_id: '66666666-6666-4666-8666-666666666666',
    session_alias: '77777777-7777-4777-8777-777777777777',
    action_id: null,
    request_id: 'req-12345678',
    trace_id: 'trace-12345678',
    duration_ms: 12,
    trusted: false,
    ...over,
  };
  return { ...base, detail: over.detail ?? {} };
}

const actor: Actor = {
  kind: 'user',
  id: USER,
  ip: null,
  userAgent: null,
  correlationId: 'corr-12345678',
};

const scope: DiagnosticsViewerScope = {
  tenantId: TENANT,
  organizationId: ORG,
  orgKind: 'staff',
  partyId: null,
  userId: USER,
  subject: HUMAN_SUB,
  actor,
};

function grants(...permissions: Permission[]): ReadonlyMap<Permission, AccessScope> {
  return new Map(permissions.map((permission) => [permission, 'all' as AccessScope]));
}

function live(permissions: readonly string[], status: 'active' | 'inactive' | null = 'active') {
  return {
    status,
    roles: [],
    departmentId: null,
    level: 'staff' as const,
    grants: grants(...(permissions as Permission[])),
  };
}

let rowsQueue: ReturnType<typeof rawRow>[][] = [];
const queries: Array<{ text: string; params: unknown[] }> = [];
const client = {
  query: vi.fn(async (text: string, params?: unknown[]) => {
    if (text === 'BEGIN READ ONLY' || text === 'COMMIT' || text === 'ROLLBACK') {
      return { rows: [] };
    }
    queries.push({ text, params: params ?? [] });
    if (text.includes('FROM diag.event e')) {
      return { rows: rowsQueue.shift() ?? [] };
    }
    return { rows: [] };
  }),
  release: vi.fn(),
};
const handle = {
  pool: { connect: vi.fn(async () => client) },
  dbName: 'bos_diag',
  close: vi.fn(),
};

function buildService() {
  const config = { DIAG_DATABASE_URL: 'postgres://u:p@localhost/bos_diag' };
  const policy = {
    environment: 'test',
    isAuthorizedOperator: (sub: string) => sub === HUMAN_SUB,
  };
  const service = new ActivityQueryService(
    config as never,
    policy as never,
    {} as never,
    { grantsFor: vi.fn() } as never,
  );
  (service as unknown as { handle: unknown }).handle = handle;
  return service;
}

const query = {
  fromMs: NOW - 3_600_000,
  toMs: NOW,
  limit: 50,
};

const baseAccess = (over: Partial<DiagnosticsAccess> = {}): DiagnosticsAccess => ({
  tenantId: TENANT,
  organizationId: ORG,
  userId: USER,
  subject: HUMAN_SUB,
  actor,
  orgKind: 'staff',
  partyId: null,
  allowPortal: false,
  hasValuesPermission: false,
  valuesAuthorized: false,
  grants: grants('diagnostics.read'),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  rowsQueue = [];
  queries.length = 0;
  client.query.mockClear();
  client.release.mockClear();
  mocks.withTx.mockImplementation(async (_db, _scope, _actor, fn: (tx: unknown) => unknown) =>
    fn({ execute: vi.fn() }),
  );
  mocks.auditRecord.mockResolvedValue(undefined);
  mocks.liveGrantsOf.mockResolvedValue(live(['diagnostics.read']));
});

describe('ActivityQueryService live access and audit', () => {
  it('uses the operator allowlist subject and refuses machines, wrong subjects and revoked grants', async () => {
    const service = buildService();
    await expect(service.authorize({ ...scope, actor: { ...actor, kind: 'machine' } }, 'diagnostics.read')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.authorize({ ...scope, subject: USER }, 'diagnostics.read')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    mocks.liveGrantsOf.mockResolvedValueOnce(live(['diagnostics.read'], 'inactive'));
    await expect(service.authorize(scope, 'diagnostics.read')).rejects.toBeInstanceOf(ForbiddenException);
    mocks.liveGrantsOf.mockResolvedValueOnce(live([]));
    await expect(service.authorize(scope, 'diagnostics.read')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('fails closed when the access audit is unavailable', async () => {
    const service = buildService();
    rowsQueue = [[rawRow()]];
    mocks.auditRecord.mockRejectedValue(new Error('audit down'));
    await expect(service.search(scope, query)).rejects.toThrow(/audit unavailable/i);
  });
});

describe('ActivityQueryService search values projection', () => {
  it('adds explicit tenant, org, env and expiry predicates, never joins values without permission and returns no raw detail', async () => {
    const service = buildService();
    rowsQueue = [[rawRow({ detail: { token: 'Bearer secretvalue123', 'lead.title': 'Do not show' } })]];
    const result = await service.search(scope, query);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.detail).toEqual({});
    const sql = queries.find((q) => q.text.includes('FROM diag.event e'))!;
    expect(sql.text).toContain('e.tenant_id = $1::uuid');
    expect(sql.text).toContain('e.organization_id = $2::uuid');
    expect(sql.text).toContain('e.env = $3');
    expect(sql.text).toContain('e.expires_at > now()');
    expect(sql.text).not.toContain('synthetic_values');
    expect(sql.params.slice(0, 3)).toEqual([TENANT, ORG, 'test']);
    expect(mocks.auditRecord).toHaveBeenCalledOnce();
    const entry = mocks.auditRecord.mock.calls[0]?.[1] as { meta: Record<string, unknown> };
    expect(Object.keys(entry.meta).sort()).toEqual([
      'action',
      'count',
      'queryRef',
      'reason',
      'receipt',
    ]);
    expect(JSON.stringify(entry.meta)).not.toContain('Do not show');
  });

  it('reads values only through an unexpired join when granted and step-up is verified, scrubbing secret shapes again', async () => {
    const service = buildService();
    mocks.liveGrantsOf.mockResolvedValue(
      live(['diagnostics.read', 'diagnostics.values.read', 'diagnostics.portal.read']),
    );
    rowsQueue = [
      [
        rawRow({
          detail: {
            'lead.title': 'Alpha',
            password: 'hunter2',
            note: 'Bearer abcdefghijklmnop',
          },
        }),
      ],
    ];
    const result = await service.search(scope, query, baseAccess({
      allowPortal: true,
      hasValuesPermission: true,
      valuesAuthorized: true,
    }));
    const detail = result.items[0]?.detail;
    expect(detail?.['lead.title']).toBe('Alpha');
    expect(detail?.password).toBe('[REDACTED-SECRET]');
    expect(detail?.note).toBe('[REDACTED-SECRET]');
    const sql = queries.find((q) => q.text.includes('FROM diag.event e'))!;
    expect(sql.text).toContain('LEFT JOIN diag.synthetic_values sv');
    expect(sql.text).toContain('sv.expires_at > now()');
    expect(sql.text).toContain('sv.tenant_id = e.tenant_id');
    expect(sql.text).toContain('sv.organization_id = e.organization_id');
    expect(sql.text).not.toContain('e.detail');
    const configs = client.query.mock.calls
      .filter(([text]) => typeof text === 'string' && text.includes("'diag.allow_portal'"))
      .map(([, params]) => (params as unknown[])[0]);
    expect(configs).toContain('true');
  });

  it('omits values when the live grant is present but step-up was not verified', async () => {
    const service = buildService();
    mocks.liveGrantsOf.mockResolvedValue(live(['diagnostics.read', 'diagnostics.values.read']));
    rowsQueue = [[rawRow({ detail: { 'lead.title': 'Hidden' } })]];
    const result = await service.search(scope, query, baseAccess({ hasValuesPermission: true }));
    expect(result.items[0]?.detail).toEqual({});
    const sql = queries.find((q) => q.text.includes('FROM diag.event e'))!;
    expect(sql.text).not.toContain('synthetic_values');
  });
});

describe('ActivityQueryService cursor and export caps', () => {
  it('binds cursors to the actor and filters and paginates by server receipt and id', async () => {
    const service = buildService();
    const first = rawRow({ id: '44444444-4444-4444-8444-444444444444', received_at: new Date(NOW - 1_000) });
    const second = rawRow({ id: '44444444-4444-4444-8444-444444444445', received_at: new Date(NOW - 2_000) });
    rowsQueue = [[first, second], [second]];
    const page1 = await service.search(scope, { ...query, limit: 1 });
    expect(page1.truncated).toBe(true);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await service.search(scope, { ...query, limit: 1, cursor: page1.nextCursor! });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();
    const secondSql = queries.filter((q) => q.text.includes('FROM diag.event e'))[1]!;
    expect(secondSql.text).toContain('(e.received_at, e.id) <');
    await expect(
      service.search({ ...scope, userId: '99999999-9999-4999-8999-999999999999' }, {
        ...query,
        limit: 1,
        cursor: page1.nextCursor!,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.search(scope, { ...query, limit: 1, cursor: page1.nextCursor!, result: 'failure' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects exports over 5,000 rows and audits the rejection', async () => {
    const service = buildService();
    mocks.liveGrantsOf.mockResolvedValue(live(['diagnostics.export']));
    rowsQueue = [
      Array.from({ length: 5_001 }, (_, i) =>
        rawRow({
          id: `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`,
          detail: {},
        }),
      ),
    ];
    await expect(service.exportJsonl(scope, query)).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(mocks.auditRecord).toHaveBeenCalled();
    const entry = mocks.auditRecord.mock.calls[0]?.[1] as { meta: Record<string, unknown> };
    expect(entry.meta.action).toBe('export_rejected');
  });
});
