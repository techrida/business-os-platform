// Unit tests of the cost-figure filter on GET /v1/audit (D29): the real AuditController answers a page whose rows are
// shaped as the audit_capture trigger writes them (to_jsonb of the row, snake_case columns, entity type = table name).
// A caller without `quotation.cost.read` keeps every row but loses unit_cost, internal_cost_total, margin_pct and a
// quotation approval snapshot's marginPct, with the canonical text of those sides withheld. Fakes, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/audit.cost-redaction.test.ts
import {
  type AuditEventDto,
  AuditEventDtoSchema,
  type Permission,
  type Scope,
} from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../authz/principal';
import { AuditController } from './audit.controller';
import type { AuditService } from './audit.service';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const caller = { tenantId: id(1), organizationId: id(2) };

let principal: Principal | undefined;
vi.mock('../tenancy/request-context', () => ({
  ctx: () => caller,
  currentPrincipal: () => principal,
}));

function staff(granted: Permission[], over: Partial<Principal> = {}): Principal {
  return {
    userId: id(3),
    zitadelUserId: 'z-me',
    tenantId: id(1),
    organizationId: id(2),
    orgKind: 'staff',
    partyId: null,
    idpOrgId: id(9),
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(granted.map((p) => [p, 'all'])),
    ...over,
  };
}

let seq = 0;
/** An event as AuditService.list returns it, with canonical text the way Postgres prints the jsonb. */
function event(entityType: string, before: unknown, after: unknown): AuditEventDto {
  seq += 1;
  const text = (v: unknown) => (v === null ? null : JSON.stringify(v));
  return AuditEventDtoSchema.parse({
    id: String(seq),
    tenantId: caller.tenantId,
    organizationId: caller.organizationId,
    chainMonth: '2026-11-01',
    seq,
    occurredAt: '2026-11-19T10:00:00.000000Z',
    actorKind: 'user',
    actorId: id(3),
    actorDisplayName: 'Asha',
    action: `${entityType}.${before === null ? 'insert' : 'update'}`,
    entityType,
    entityId: id(100 + seq),
    before,
    after,
    meta: null,
    canonical: { before: text(before), after: text(after), meta: null },
    ip: null,
    userAgent: null,
    correlationId: 'corr-1',
    prevHash: '00'.repeat(32),
    hash: 'ab'.repeat(32),
  });
}

const lineBefore = {
  id: id(50),
  line_no: 1,
  description: 'Router',
  unit_price: '1000.00',
  unit_cost: '700.00',
};
const lineAfter = { ...lineBefore, unit_price: '1100.00', unit_cost: '720.00' };
const versionAfter = {
  id: id(60),
  total: '2240.00',
  internal_cost_total: '1440.00',
  margin_pct: '35.7143',
};
const requestAfter = {
  id: id(70),
  document_type: 'quotation_version',
  status: 'pending',
  snapshot: {
    nprTotal: '2240.00',
    marginPct: '35.7143',
    currency: 'NPR',
    customerName: 'Himal Traders',
  },
};
const memoAfter = { id: id(80), document_type: 'memo', snapshot: { marginPct: 'not a quotation' } };

const fakeAudit = { list: vi.fn(), verifyChain: vi.fn() };
let controller: AuditController;

function page() {
  seq = 0;
  return [
    event('quotation_lines', lineBefore, lineAfter),
    event('quotation_versions', null, versionAfter),
    event('approval_requests', null, requestAfter),
    event('approval_requests', null, memoAfter),
    event('quotations', null, { number: 'Q-1', total: '2240.00' }),
  ];
}

beforeEach(() => {
  vi.resetAllMocks();
  fakeAudit.list.mockResolvedValue(page());
  controller = new AuditController(fakeAudit as unknown as AuditService);
});

describe('GET /v1/audit cost figures (D29)', () => {
  it('serves every figure, and the canonical text, to a reader holding quotation.cost.read', async () => {
    principal = staff(['audit.read', 'quotation.cost.read']);
    const { items } = await controller.list({});
    expect(items).toEqual(page());
  });

  it('keeps every row but removes the cost keys for a reader without quotation.cost.read', async () => {
    principal = staff(['audit.read']);
    const { items } = await controller.list({});
    expect(items).toHaveLength(5);
    const [line, version, request, memo, quotation] = items;

    expect(line!.before).not.toHaveProperty('unit_cost');
    expect(line!.after).not.toHaveProperty('unit_cost');
    expect(line!.after).toMatchObject({ unit_price: '1100.00', description: 'Router' });
    expect(line!.canonical).toEqual({ before: null, after: null, meta: null });
    expect(JSON.stringify(line)).not.toContain('700.00');
    expect(JSON.stringify(line)).not.toContain('720.00');

    expect(version!.after).not.toHaveProperty('internal_cost_total');
    expect(version!.after).not.toHaveProperty('margin_pct');
    expect(version!.after).toMatchObject({ total: '2240.00' });
    expect(version!.before).toBeNull();
    expect(version!.canonical.after).toBeNull();
    expect(JSON.stringify(version)).not.toContain('35.7143');

    expect(request!.after).toMatchObject({ status: 'pending', snapshot: { nprTotal: '2240.00' } });
    expect((request!.after as typeof requestAfter).snapshot).not.toHaveProperty('marginPct');
    expect(JSON.stringify(request)).not.toContain('35.7143');

    // Another document type's snapshot and a row without cost columns are served as stored.
    expect(memo).toEqual(page()[3]);
    expect(quotation).toEqual(page()[4]);
  });

  it('removes the figures for a portal caller even if a role row grants the key, and for a missing principal', async () => {
    principal = staff(['audit.read', 'quotation.cost.read'], {
      orgKind: 'customer',
      partyId: id(20),
    });
    expect(JSON.stringify((await controller.list({})).items)).not.toContain('35.7143');
    principal = undefined;
    expect(JSON.stringify((await controller.list({})).items)).not.toContain('720.00');
  });

  it('removes the figures for an inactive user who still holds the grant', async () => {
    principal = staff(['audit.read', 'quotation.cost.read'], { status: 'inactive' });
    expect(JSON.stringify((await controller.list({})).items)).not.toContain('720.00');
  });
});

// P5 labour cost (D-P5-07): rate cards need cost_rate.read, timesheet costs need timesheet.cost.read, each on its own.
describe('GET /v1/audit labour cost figures (P5, carry-forward 4)', () => {
  const rateBefore = {
    id: id(90),
    user_id: id(91),
    effective_from: '2026-11-01',
    hourly_rate: '1250.00',
    daily_rate: '10000.00',
    cost_rate: '1250.00',
    currency: 'NPR',
  };
  const rateAfter = { ...rateBefore, hourly_rate: '1300.00', daily_rate: '10400.00' };
  const entryAfter = {
    id: id(92),
    project_id: id(93),
    work_date: '2026-11-20',
    hours: '8.00',
    billable: true,
    status: 'approved',
    frozen_cost_rate: '1300.00',
    frozen_hourly_rate: '1300.00',
    computed_cost: '10400.00',
  };
  const timesheetRequest = {
    id: id(94),
    document_type: 'timesheet_entry',
    status: 'pending',
    snapshot: { hours: '8.00', computedCost: '10400.00', frozenCostRate: '1300.00' },
  };

  function p5Page() {
    seq = 0;
    return [
      event('employee_cost_rates', rateBefore, rateAfter),
      event('timesheet_entries', null, entryAfter),
      event('approval_requests', null, timesheetRequest),
      event('quotation_lines', lineBefore, lineAfter),
    ];
  }

  beforeEach(() => {
    fakeAudit.list.mockResolvedValue(p5Page());
  });

  it('removes rate and cost keys, and withholds the canonical text, for a reader with neither grant', async () => {
    principal = staff(['audit.read', 'quotation.cost.read']);
    const { items } = await controller.list({});
    const [rate, entry, request, line] = items;

    for (const key of ['hourly_rate', 'daily_rate', 'cost_rate']) {
      expect(rate!.before).not.toHaveProperty(key);
      expect(rate!.after).not.toHaveProperty(key);
    }
    expect(rate!.after).toMatchObject({ effective_from: '2026-11-01', currency: 'NPR' });
    expect(rate!.canonical).toEqual({ before: null, after: null, meta: null });

    for (const key of ['frozen_cost_rate', 'frozen_hourly_rate', 'computed_cost']) {
      expect(entry!.after).not.toHaveProperty(key);
    }
    expect(entry!.after).toMatchObject({ hours: '8.00', status: 'approved' });
    expect(entry!.canonical.after).toBeNull();

    expect((request!.after as typeof timesheetRequest).snapshot).toEqual({ hours: '8.00' });

    // The quotation grant still reveals the quotation figures.
    expect(line).toEqual(p5Page()[3]);
    for (const figure of ['1250.00', '1300.00', '10000.00', '10400.00']) {
      expect(JSON.stringify(items)).not.toContain(figure);
    }
  });

  it('serves the rate card with cost_rate.read but still hides timesheet costs', async () => {
    principal = staff(['audit.read', 'cost_rate.read']);
    const [rate, entry, request] = (await controller.list({})).items;
    expect(rate).toEqual(p5Page()[0]);
    expect(entry!.after).not.toHaveProperty('computed_cost');
    expect((request!.after as typeof timesheetRequest).snapshot).not.toHaveProperty('computedCost');
  });

  it('serves timesheet costs with timesheet.cost.read but still hides the rate card', async () => {
    principal = staff(['audit.read', 'timesheet.cost.read']);
    const [rate, entry, request, line] = (await controller.list({})).items;
    expect(entry).toEqual(p5Page()[1]);
    expect(request).toEqual(p5Page()[2]);
    expect(rate!.after).not.toHaveProperty('hourly_rate');
    expect(line!.after).not.toHaveProperty('unit_cost');
  });

  it('serves every figure to a reader holding all three grants', async () => {
    principal = staff([
      'audit.read',
      'quotation.cost.read',
      'cost_rate.read',
      'timesheet.cost.read',
    ]);
    expect((await controller.list({})).items).toEqual(p5Page());
  });

  it('removes labour cost for a portal caller even if a role row grants the keys', async () => {
    principal = staff(['audit.read', 'cost_rate.read', 'timesheet.cost.read'], {
      orgKind: 'customer',
      partyId: id(20),
    });
    const text = JSON.stringify((await controller.list({})).items);
    expect(text).not.toContain('1300.00');
    expect(text).not.toContain('10400.00');
  });
});
