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

const list = vi.fn();
/** GET v1/audit reads through listWithApprovalTypes (P7, H01; R-13); it wraps `list`, so the tests keep stubbing `list`. */
const fakeAudit = {
  list,
  listWithApprovalTypes: async (scope: unknown, q: unknown) => ({
    items: (await list(scope, q)) as unknown,
    approvalTypes: new Map<string, string>(),
  }),
  verifyChain: vi.fn(),
};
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
  controller = new AuditController(fakeAudit as unknown as AuditService, {} as never);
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

// C09 (R-81): a quotation approval request's routing facts carry marginPct and marginKnown; the facts follow the same
// permission as the snapshot.
describe('GET /v1/audit quotation approval facts (C09)', () => {
  const factsRequest = {
    id: id(71),
    document_type: 'quotation_version',
    status: 'pending',
    facts: {
      amountNpr: '2240.00',
      marginPct: '14.9990',
      marginKnown: true,
      nonStandardTerms: false,
    },
    snapshot: { nprTotal: '2240.00', currency: 'NPR' },
  };
  const otherFacts = { id: id(81), document_type: 'memo', facts: { marginPct: 'not a quotation' } };

  beforeEach(() => {
    seq = 0;
    fakeAudit.list.mockResolvedValue([
      event('approval_requests', null, factsRequest),
      event('approval_requests', null, otherFacts),
    ]);
  });

  it('removes marginPct and marginKnown from the facts, with the canonical text, without quotation.cost.read', async () => {
    principal = staff(['audit.read']);
    const [request, memo] = (await controller.list({})).items;
    const after = request!.after as typeof factsRequest;
    expect(after.facts).toEqual({ amountNpr: '2240.00', nonStandardTerms: false });
    expect(after.snapshot).toEqual(factsRequest.snapshot);
    expect(request!.canonical.after).toBeNull();
    expect(JSON.stringify(request)).not.toContain('14.999');
    expect(JSON.stringify(request)).not.toContain('marginKnown');
    expect((memo!.after as typeof otherFacts).facts).toEqual(otherFacts.facts);
  });

  it('serves the facts as stored with quotation.cost.read', async () => {
    principal = staff(['audit.read', 'quotation.cost.read']);
    const [request] = (await controller.list({})).items;
    expect((request!.after as typeof factsRequest).facts).toEqual(factsRequest.facts);
    expect(request!.canonical.after).not.toBeNull();
  });
});

describe('GET /v1/audit approval eligible snapshot (X-W04 review)', () => {
  const eligibleRequest = {
    id: id(72),
    document_type: 'memo',
    status: 'pending',
    facts: { amountNpr: '100.00' },
    eligible_snapshot: { steps: [{ stepId: 'finance', names: ['Mina'] }] },
  };

  beforeEach(() => {
    seq = 0;
    fakeAudit.list.mockResolvedValue([event('approval_requests', null, eligibleRequest)]);
  });

  it('removes eligible_snapshot, with the canonical text, without approvals.requests.act', async () => {
    principal = staff(['audit.read']);
    const [request] = (await controller.list({})).items;
    const after = request!.after as Record<string, unknown>;
    expect(after).not.toHaveProperty('eligible_snapshot');
    expect(after.facts).toEqual(eligibleRequest.facts);
    expect(request!.canonical.after).toBeNull();
    expect(JSON.stringify(request)).not.toContain('Mina');
  });

  it('serves eligible_snapshot as stored with approvals.requests.act', async () => {
    principal = staff(['audit.read', 'approvals.requests.act']);
    const [request] = (await controller.list({})).items;
    expect((request!.after as typeof eligibleRequest).eligible_snapshot).toEqual(
      eligibleRequest.eligible_snapshot,
    );
    expect(request!.canonical.after).not.toBeNull();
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

    for (const key of ['hourly_rate', 'daily_rate']) {
      expect(rate!.before).not.toHaveProperty(key);
      expect(rate!.after).not.toHaveProperty(key);
    }
    expect(rate!.after).toMatchObject({ effective_from: '2026-11-01', currency: 'NPR' });
    expect(rate!.canonical).toEqual({ before: null, after: null, meta: null });

    for (const key of ['frozen_cost_rate', 'computed_cost']) {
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

// 0227 billable figures: the billable rates of a rate card row follow cost_rate.read and the frozen billable rate and
// amount of an entry follow timesheet.cost.read, exactly as the cost columns beside them do.
describe('GET /v1/audit billable labour figures (P5, 0227)', () => {
  const rateBefore = {
    id: id(95),
    user_id: id(96),
    effective_from: '2026-11-01',
    hourly_rate: '900.00',
    daily_rate: null,
    billable_hourly_rate: '2150.000000',
    billable_daily_rate: '17200.000000',
    currency: 'NPR',
  };
  const rateAfter = { ...rateBefore, billable_hourly_rate: '2275.000000' };
  const entryAfter = {
    id: id(97),
    project_id: id(98),
    work_date: '2026-11-20',
    hours: '4.00',
    billable: true,
    status: 'approved',
    frozen_cost_rate: '900.000000',
    computed_cost: '3600.00',
    frozen_billable_rate: '2275.000000',
    computed_billable_amount: '9100.00',
  };
  const BILLABLE_FIGURES = ['2150.000000', '17200.000000', '2275.000000', '9100.00'];

  function billablePage() {
    seq = 0;
    return [
      event('employee_cost_rates', rateBefore, rateAfter),
      event('timesheet_entries', null, entryAfter),
    ];
  }

  beforeEach(() => {
    fakeAudit.list.mockResolvedValue(billablePage());
  });

  it('removes the billable keys, and withholds the canonical text, without either grant', async () => {
    principal = staff(['audit.read', 'quotation.cost.read']);
    const { items } = await controller.list({});
    const [rate, entry] = items;
    for (const key of ['billable_hourly_rate', 'billable_daily_rate']) {
      expect(rate!.before).not.toHaveProperty(key);
      expect(rate!.after).not.toHaveProperty(key);
    }
    expect(rate!.canonical).toEqual({ before: null, after: null, meta: null });
    for (const key of ['frozen_billable_rate', 'computed_billable_amount']) {
      expect(entry!.after).not.toHaveProperty(key);
    }
    expect(entry!.after).toMatchObject({ hours: '4.00', billable: true, status: 'approved' });
    expect(entry!.canonical.after).toBeNull();
    for (const figure of BILLABLE_FIGURES) {
      expect(JSON.stringify(items)).not.toContain(figure);
    }
  });

  it('serves the billable rates with cost_rate.read and still hides the billable amount', async () => {
    principal = staff(['audit.read', 'cost_rate.read']);
    const [rate, entry] = (await controller.list({})).items;
    expect(rate).toEqual(billablePage()[0]);
    expect(entry!.after).not.toHaveProperty('frozen_billable_rate');
    expect(entry!.after).not.toHaveProperty('computed_billable_amount');
  });

  it('serves the billable amount with timesheet.cost.read and still hides the billable rates', async () => {
    principal = staff(['audit.read', 'timesheet.cost.read']);
    const [rate, entry] = (await controller.list({})).items;
    expect(entry).toEqual(billablePage()[1]);
    expect(rate!.after).not.toHaveProperty('billable_hourly_rate');
    expect(rate!.after).not.toHaveProperty('billable_daily_rate');
  });

  it('removes the billable figures for a portal caller even if a role row grants the keys', async () => {
    principal = staff(['audit.read', 'cost_rate.read', 'timesheet.cost.read'], {
      orgKind: 'customer',
      partyId: id(20),
    });
    const text = JSON.stringify((await controller.list({})).items);
    for (const figure of BILLABLE_FIGURES) expect(text).not.toContain(figure);
  });
});

// P5 project cost: a change request's internal cost and margin impact need project.cost.read. Budget amounts are
// not cost figures to this filter (they follow project.budget.read), so they stay.
describe('GET /v1/audit project cost figures (P5)', () => {
  const budgetBefore = {
    id: id(110),
    project_id: id(111),
    kind: 'baseline',
    revision_no: 0,
    status: 'draft',
    currency: 'USD',
    fx_rate: '133.250000',
    total_amount: '7501.00',
    total_npr_equiv: '999508.25',
  };
  const budgetAfter = { ...budgetBefore, status: 'pending_approval' };
  const budgetLineAfter = {
    id: id(112),
    budget_id: id(110),
    line_no: 1,
    category: 'labour',
    description: 'Engineering',
    amount: '7501.00',
    npr_equiv: '999508.25',
  };
  const changeBefore = {
    id: id(113),
    project_id: id(111),
    number: 'CR-1',
    status: 'assessing',
    amount: '-4321.00',
    npr_equivalent: '-4321.00',
    internal_cost_impact_npr: '-2777.77',
    margin_impact_pct: '3.3333',
  };
  const changeAfter = { ...changeBefore, status: 'pending_internal_approval' };
  const changeRequest = {
    id: id(114),
    document_type: 'change_request',
    status: 'pending',
    snapshot: {
      amountNpr: '4321.00',
      internalCostImpactNpr: '-2777.77',
      marginImpactPct: '3.3333',
    },
    facts: { amountNpr: '4321.00', direction: 'descope', projectId: id(111) },
  };
  // The routing facts of a budget's approval carry its NPR total.
  const budgetRequest = {
    id: id(115),
    document_type: 'project_budget',
    status: 'pending',
    snapshot: { title: 'Baseline' },
    facts: {
      amountNpr: '999508.25',
      budgetKind: 'baseline',
      requesterIsFounder: false,
      projectId: id(111),
    },
  };
  const hidden = ['2777.77', '3.3333'];

  function projectPage() {
    seq = 0;
    return [
      event('project_budgets', budgetBefore, budgetAfter),
      event('project_budget_lines', null, budgetLineAfter),
      event('project_change_requests', changeBefore, changeAfter),
      event('approval_requests', null, changeRequest),
      event('approval_requests', null, budgetRequest),
    ];
  }

  beforeEach(() => {
    fakeAudit.list.mockResolvedValue(projectPage());
  });

  it('removes the internal cost impact, with the canonical text, without project.cost.read, and keeps budget figures', async () => {
    principal = staff([
      'audit.read',
      'project.budget.read',
      'quotation.cost.read',
      'timesheet.cost.read',
    ]);
    const page = projectPage();
    const items = (await controller.list({})).items;
    const [budget, line, change, request, budgetApproval] = items;

    // Budget amounts follow project.budget.read (record-scoped), not project.cost.read: the rows, their figures and
    // their canonical text pass unchanged (lead decision, P5-U1 fix round 2).
    expect(budget).toEqual(page[0]);
    expect(budget!.after).toMatchObject({ total_amount: '7501.00', total_npr_equiv: '999508.25' });
    expect(line).toEqual(page[1]);
    expect(line!.after).toMatchObject({ amount: '7501.00', npr_equiv: '999508.25' });
    expect(budgetApproval).toEqual(page[4]);

    for (const key of ['internal_cost_impact_npr', 'margin_impact_pct']) {
      expect(change!.before).not.toHaveProperty(key);
      expect(change!.after).not.toHaveProperty(key);
    }
    // The customer-facing price stays: only the internal figures go.
    expect(change!.after).toMatchObject({ amount: '-4321.00', npr_equivalent: '-4321.00' });
    expect(change!.canonical).toEqual({ before: null, after: null, meta: null });

    expect((request!.after as typeof changeRequest).snapshot).toEqual({ amountNpr: '4321.00' });
    // A change request's amountNpr fact is the customer price, not internal cost: it stays.
    expect((request!.after as typeof changeRequest).facts).toEqual(changeRequest.facts);
    expect(request!.canonical.after).toBeNull();

    for (const figure of hidden) expect(JSON.stringify(items)).not.toContain(figure);
  });

  it('serves every project figure, and the canonical text, with project.cost.read', async () => {
    principal = staff(['audit.read', 'project.cost.read']);
    expect((await controller.list({})).items).toEqual(projectPage());
  });

  it('removes project cost for a portal caller even if a role row grants the key', async () => {
    principal = staff(['audit.read', 'project.cost.read'], {
      orgKind: 'customer',
      partyId: id(20),
    });
    const text = JSON.stringify((await controller.list({})).items);
    for (const figure of hidden) expect(text).not.toContain(figure);
  });
});
