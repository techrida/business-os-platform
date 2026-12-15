// Unit tests of the P5 contracts (US-204 to US-219): the lifecycle, the checklists, money and threshold rules
// (including the descope addendum, carry-forward 2), the safe `customerVisible` default (carry-forward 5), the
// portal allowlists, and that the root barrel re-exports every module (carry-forward 9).
import { describe, expect, it } from 'vitest';

import * as root from '../index.js';
import { SUPPLY_TYPES } from '../sales-classification.js';
import * as budgets from './budgets.js';
import * as changeRequests from './change-requests.js';
import * as common from './common.js';
import * as handovers from './handovers.js';
import * as milestones from './milestones.js';
import * as pm from './pm.js';
import * as portal from './portal.js';
import * as projects from './projects.js';
import * as timesheets from './timesheets.js';
import * as uat from './uat.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-12-01T10:00:00.000Z';

describe('project business categories', () => {
  it('pins the business categories and the type of each supply type', () => {
    expect([...projects.PROJECT_BUSINESS_CATEGORIES]).toEqual([
      'custom_software',
      'website',
      'mobile_app',
      'erp',
      'ai_automation',
      'consulting',
      'support_amc',
      'hardware_supply',
    ]);
    expect(projects.PROJECT_TYPE_BY_SUPPLY).toEqual({
      goods: 'hardware',
      service: 'service',
      mixed: 'mixed',
    });
    expect(Object.keys(projects.PROJECT_TYPE_BY_SUPPLY).sort()).toEqual([...SUPPLY_TYPES].sort());
  });

  it('accepts a type and a category in the plan body, and refuses an unknown category', () => {
    expect(
      projects.UpdateProjectPlanBodySchema.safeParse({
        expectedVersion: 1,
        type: 'hardware',
        businessCategory: 'erp',
      }).success,
    ).toBe(true);
    expect(
      projects.UpdateProjectPlanBodySchema.safeParse({
        expectedVersion: 1,
        businessCategory: null,
      }).success,
    ).toBe(true);
    expect(
      projects.UpdateProjectPlanBodySchema.safeParse({
        expectedVersion: 1,
        businessCategory: 'retail',
      }).success,
    ).toBe(false);
    const manual = {
      name: 'Mobile app',
      type: 'software',
      projectManagerUserId: id(2),
      description: 'Build a customer app',
    };
    expect(
      projects.CreateManualProjectBodySchema.safeParse({
        ...manual,
        businessCategory: 'website',
      }).success,
    ).toBe(true);
    expect(projects.CreateManualProjectBodySchema.safeParse(manual).success).toBe(true);
  });
});

describe('project list search', () => {
  it('ignores a search shorter than two letters and trims useful searches', () => {
    expect(projects.ListProjectsQuerySchema.parse({ q: 'a' }).q).toBeUndefined();
    expect(projects.ListProjectsQuerySchema.parse({ q: ' ab ' }).q).toBe('ab');
    expect(() => projects.ListProjectsQuerySchema.parse({ q: 'x'.repeat(101) })).toThrow();
  });
});

describe('barrel (carry-forward 9)', () => {
  it.each([
    ['common', common],
    ['projects', projects],
    ['handovers', handovers],
    ['budgets', budgets],
    ['milestones', milestones],
    ['timesheets', timesheets],
    ['change-requests', changeRequests],
    ['uat', uat],
    ['pm', pm],
    ['portal', portal],
  ] as const)('re-exports every export of %s from @bos/contracts', (_name, module) => {
    const names = Object.keys(module);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect((root as Record<string, unknown>)[name], name).toBe(
        (module as Record<string, unknown>)[name],
      );
    }
  });
});

describe('decimal helpers', () => {
  it('compares and takes magnitudes exactly, without floating point', () => {
    expect(common.compareDecimal('100000.01', '100000.00')).toBe(1);
    expect(common.compareDecimal('-0.01', '0')).toBe(-1);
    expect(common.compareDecimal('5', '5.00')).toBe(0);
    expect(common.decimalMagnitude('-1500.5')).toBe('1500.50');
    expect(common.decimalMagnitude('0')).toBe('0.00');
    expect(common.decimalMagnitude('9999999999999999.99')).toBe('9999999999999999.99');
  });

  it('bands an NPR amount by its magnitude', () => {
    expect(common.approvalBandOf('100000.00')).toBe('base');
    expect(common.approvalBandOf('100000.01')).toBe('management');
    expect(common.approvalBandOf('-100000.01')).toBe('management');
    expect(common.approvalBandOf('1000000.00')).toBe('management');
    expect(common.approvalBandOf('1000000.01')).toBe('founder');
    expect(common.approvalBandOf('-1000000.01')).toBe('founder');
  });

  it('requires an NPR amount to be its own equivalent, with the same sign', () => {
    const ok = common.P5MoneyWithNprSchema.safeParse({
      amount: '100.00',
      currency: 'NPR',
      nprEquivalent: '100.00',
    });
    expect(ok.success).toBe(true);
    expect(
      common.P5MoneyWithNprSchema.safeParse({
        amount: '100',
        currency: 'NPR',
        nprEquivalent: '101',
      }).success,
    ).toBe(false);
    expect(
      common.P5MoneyWithNprSchema.safeParse({
        amount: '-10',
        currency: 'USD',
        nprEquivalent: '1350',
      }).success,
    ).toBe(false);
  });
});

describe('malformed amounts are refused, never thrown', () => {
  it.each(['abc', '1e5', '1,000.00', '', '1.234'])('refuses %j in every money schema', (bad) => {
    expect(() =>
      common.P5MoneyWithNprSchema.safeParse({
        amount: bad,
        currency: 'NPR',
        nprEquivalent: '1.00',
      }),
    ).not.toThrow();
    expect(
      common.P5MoneyWithNprSchema.safeParse({ amount: bad, currency: 'NPR', nprEquivalent: '1.00' })
        .success,
    ).toBe(false);
    const budget = {
      currency: 'NPR',
      lines: [{ category: 'labour', description: 'Work', amount: bad, nprEquivalent: bad }],
      total: '1.00',
      totalNpr: '1.00',
    };
    expect(() => budgets.ProjectBudgetDraftSchema.safeParse(budget)).not.toThrow();
    expect(budgets.ProjectBudgetDraftSchema.safeParse(budget).success).toBe(false);
    const assessment = {
      expectedVersion: 1,
      scopeImpact: 'More',
      effortHours: '1',
      timelineImpactDays: 0,
      budgetImpact: 'Some',
      pricing: 'priced',
      currency: 'NPR',
      amount: bad,
      nprEquivalent: '1.00',
      internalCostImpactNpr: null,
      marginImpactPct: null,
    };
    expect(() => changeRequests.ChangeRequestAssessmentSchema.safeParse(assessment)).not.toThrow();
    expect(changeRequests.ChangeRequestAssessmentSchema.safeParse(assessment).success).toBe(false);
  });
});

describe('project lifecycle (D-P5-02, D-P5-10)', () => {
  // The lead's move table (DESIGN 0), written out here so the test does not echo the implementation.
  const expectedMoves: Record<string, readonly string[]> = {
    draft: ['planned', 'cancelled'],
    planned: ['active', 'on_hold', 'cancelled'],
    active: ['on_hold', 'awaiting_customer', 'uat', 'cancelled'],
    on_hold: ['active', 'cancelled'],
    awaiting_customer: ['active', 'cancelled'],
    uat: ['active', 'completed'],
    completed: [],
    cancelled: [],
  };

  it('has the eight statuses, in order (D-P5-02)', () => {
    expect(projects.PROJECT_STATUSES).toEqual([
      'draft',
      'planned',
      'active',
      'on_hold',
      'awaiting_customer',
      'uat',
      'completed',
      'cancelled',
    ]);
  });

  it('allows exactly the moves of the lifecycle table, for all 64 pairs', () => {
    expect(projects.PROJECT_STATUS_TRANSITIONS).toEqual(expectedMoves);
    for (const from of projects.PROJECT_STATUSES) {
      for (const to of projects.PROJECT_STATUSES) {
        expect(projects.canMoveProject(from, to), `${from} -> ${to}`).toBe(
          expectedMoves[from]!.includes(to),
        );
      }
    }
  });

  it('completes only from UAT, and cancels only from the open statuses', () => {
    expect(projects.canMoveProject('uat', 'completed')).toBe(true);
    expect(projects.canMoveProject('active', 'completed')).toBe(false);
    expect(projects.canMoveProject('on_hold', 'completed')).toBe(false);
    expect(projects.canMoveProject('awaiting_customer', 'completed')).toBe(false);
    expect(projects.canMoveProject('uat', 'cancelled')).toBe(false);
    expect(projects.canMoveProject('on_hold', 'uat')).toBe(false);
    expect(projects.canMoveProject('awaiting_customer', 'uat')).toBe(false);
    expect(projects.canMoveProject('draft', 'active')).toBe(false);
    expect(projects.canMoveProject('uat', 'active')).toBe(true);
    for (const from of ['draft', 'planned', 'active', 'on_hold', 'awaiting_customer'] as const) {
      expect(projects.canMoveProject(from, 'cancelled'), from).toBe(true);
    }
  });

  it('has Completed and Cancelled as the only terminal statuses', () => {
    const terminal = projects.PROJECT_STATUSES.filter(
      (s) => projects.PROJECT_STATUS_TRANSITIONS[s].length === 0,
    );
    expect(terminal).toEqual(['completed', 'cancelled']);
    for (const to of projects.PROJECT_STATUSES) {
      expect(projects.canMoveProject('completed', to)).toBe(false);
      expect(projects.canMoveProject('cancelled', to)).toBe(false);
    }
  });

  it.each([
    ['AwaitCustomerBodySchema', projects.AwaitCustomerBodySchema],
    ['RevertProjectFromUatBodySchema', projects.RevertProjectFromUatBodySchema],
    ['RequestProjectCancellationBodySchema', projects.RequestProjectCancellationBodySchema],
  ] as const)('%s needs a reason, trimmed', (_name, schema) => {
    expect(schema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(schema.safeParse({ expectedVersion: 1, reason: '   ' }).success).toBe(false);
    const parsed = schema.safeParse({ expectedVersion: 2, reason: '  Waiting on site access  ' });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.reason).toBe('Waiting on site access');
    expect(schema.safeParse({ expectedVersion: 0, reason: 'Late' }).success).toBe(false);
  });

  it.each([
    ['ResumeFromCustomerBodySchema', projects.ResumeFromCustomerBodySchema],
    ['MoveProjectToUatBodySchema', projects.MoveProjectToUatBodySchema],
  ] as const)('%s carries only the version', (_name, schema) => {
    expect(schema.safeParse({ expectedVersion: 1 }).success).toBe(true);
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ expectedVersion: 1, reason: 'extra' }).success).toBe(false);
  });

  it('carries the plan version and the cancellation on the project', () => {
    const shape = projects.ProjectDtoSchema.shape;
    expect(shape.planVersion.safeParse(1).success).toBe(true);
    expect(shape.planVersion.safeParse(0).success).toBe(false);
    expect(shape.planVersion.safeParse(1.5).success).toBe(false);
    expect(shape.cancelledAt.safeParse(null).success).toBe(true);
    expect(shape.cancelledAt.safeParse(now).success).toBe(true);
    expect(shape.cancelReason.safeParse(null).success).toBe(true);
    expect(shape.cancelReason.safeParse('Customer withdrew').success).toBe(true);
  });

  const entry = (
    item: projects.ClosureChecklistItem,
    state: projects.ClosureItemState,
  ): projects.ClosureChecklistEntry => ({
    item,
    state,
    waiverApprovalRequestId: state === 'waived' ? id(9) : null,
    note: null,
    completedAt: state === 'open' ? null : now,
    completedByUserId: state === 'open' ? null : id(1),
  });

  it('completes only when all five closure items are done or waived', () => {
    const all = projects.CLOSURE_CHECKLIST_ITEMS.map((i) => entry(i, 'done'));
    expect(projects.CLOSURE_CHECKLIST_ITEMS).toHaveLength(5);
    expect(projects.closureComplete(all)).toBe(true);
    expect(projects.ClosureChecklistSchema.safeParse(all).success).toBe(true);

    const waived = all.map((e) => (e.item === 'uat_signed_off' ? entry(e.item, 'waived') : e));
    expect(projects.closureComplete(waived)).toBe(true);
    expect(projects.ClosureChecklistSchema.safeParse(waived).success).toBe(true);

    const open = all.map((e, i) => (i === 4 ? entry(e.item, 'open') : e));
    expect(projects.closureComplete(open)).toBe(false);
    expect(projects.closureComplete(all.slice(0, 4))).toBe(false);
  });

  it('counts a waived item only where a waiver is allowed, as ClosureChecklistSchema does (D-P5-12)', () => {
    const all = projects.CLOSURE_CHECKLIST_ITEMS.map((i) => entry(i, 'done'));
    const billingWaived = all.map((e) =>
      e.item === 'billing_complete' ? entry(e.item, 'waived') : e,
    );
    expect(projects.ClosureChecklistSchema.safeParse(billingWaived).success).toBe(false);
    expect(projects.closureComplete(billingWaived)).toBe(false);
  });

  it('refuses a waived item without its waiver, and a checklist out of order', () => {
    const all = projects.CLOSURE_CHECKLIST_ITEMS.map((i) => entry(i, 'done'));
    const unbacked = all.map((e, i) => (i === 0 ? { ...e, state: 'waived' as const } : e));
    expect(projects.ClosureChecklistSchema.safeParse(unbacked).success).toBe(false);
    expect(projects.ClosureChecklistSchema.safeParse([...all].reverse()).success).toBe(false);
  });

  it('waives only the UAT sign-off item (S3, D-P5-12)', () => {
    const all = projects.CLOSURE_CHECKLIST_ITEMS.map((i) => entry(i, 'done'));
    for (const item of projects.CLOSURE_CHECKLIST_ITEMS) {
      const waived = all.map((e) => (e.item === item ? entry(item, 'waived') : e));
      expect(projects.ClosureChecklistSchema.safeParse(waived).success, item).toBe(
        item === 'uat_signed_off',
      );
    }
  });

  it.each([undefined, null, ''])(
    'accepts an internal manual project with customer %s',
    (customerPartyId) => {
      expect(
        projects.CreateManualProjectBodySchema.safeParse({
          name: 'Internal planning',
          type: 'service',
          customerPartyId,
          projectManagerUserId: id(2),
          description: '  Improve operations  ',
        }),
      ).toMatchObject({ success: true, data: { description: 'Improve operations' } });
    },
  );

  it('needs a reason for a manual project, a hold and a project manager change (D-P5-01, D-P5-15)', () => {
    const manual = {
      name: 'Network refresh',
      type: 'service',
      customerPartyId: id(1),
      projectManagerUserId: id(2),
    };
    expect(projects.CreateManualProjectBodySchema.safeParse(manual).success).toBe(false);
    expect(
      projects.CreateManualProjectBodySchema.safeParse({ ...manual, reason: 'Signed by phone' })
        .success,
    ).toBe(true);
    expect(
      projects.HoldProjectBodySchema.safeParse({ expectedVersion: 1, reason: ' ' }).success,
    ).toBe(false);
    expect(
      projects.ReassignProjectManagerBodySchema.safeParse({
        expectedVersion: 3,
        projectManagerUserId: id(4),
        reason: 'Leave',
      }).success,
    ).toBe(true);
  });

  it('refuses a plan that ends before it starts, or names a team member twice', () => {
    expect(
      projects.UpdateProjectPlanBodySchema.safeParse({
        expectedVersion: 1,
        plannedStart: '2026-12-10',
        plannedEnd: '2026-12-01',
      }).success,
    ).toBe(false);
    const member = { userId: id(5), projectRole: 'Engineer', joinedOn: '2026-12-01' };
    expect(
      projects.UpdateProjectPlanBodySchema.safeParse({ expectedVersion: 1, team: [member, member] })
        .success,
    ).toBe(false);
  });
});

describe('handovers (US-204, US-205, D-P5-15)', () => {
  const full = handovers.HANDOVER_CHECKLIST_ITEMS.map((item) => ({
    item,
    content: `About ${item}`,
  }));

  it('lists the required items and finds the missing or blank ones', () => {
    for (const item of [
      'scope',
      'exclusions',
      'payment_plan',
      'milestones',
      'customer_access',
      'risks',
    ]) {
      expect(handovers.HANDOVER_CHECKLIST_ITEMS).toContain(item);
    }
    expect(handovers.missingHandoverItems(full)).toEqual([]);
    const blank = full.map((e) => (e.item === 'risks' ? { ...e, content: '   ' } : e));
    expect(handovers.missingHandoverItems(blank)).toEqual(['risks']);
    expect(handovers.missingHandoverItems([])).toEqual([...handovers.HANDOVER_CHECKLIST_ITEMS]);
  });

  it('needs a reason to return, none to accept', () => {
    expect(
      handovers.DecideHandoverBodySchema.safeParse({ decision: 'return', expectedVersion: 1 })
        .success,
    ).toBe(false);
    expect(
      handovers.DecideHandoverBodySchema.safeParse({
        decision: 'return',
        expectedVersion: 1,
        reason: 'No PO attached',
      }).success,
    ).toBe(true);
    expect(
      handovers.DecideHandoverBodySchema.safeParse({ decision: 'accept', expectedVersion: 1 })
        .success,
    ).toBe(true);
  });

  it('escalates after the second return', () => {
    expect(handovers.handoverNeedsEscalation(1)).toBe(false);
    expect(handovers.handoverNeedsEscalation(2)).toBe(true);
    expect(handovers.handoverNeedsEscalation(3)).toBe(true);
  });

  it('refuses a checklist naming an item twice', () => {
    expect(
      handovers.SaveHandoverBodySchema.safeParse({
        expectedVersion: 1,
        checklist: [full[0], full[0]],
      }).success,
    ).toBe(false);
  });
});

describe('budgets (US-208, D-P5-09)', () => {
  const line = (amount: string, nprEquivalent = amount) => ({
    category: 'labour' as const,
    description: 'Engineers',
    amount,
    nprEquivalent,
  });

  it('accepts totals equal to the sum of the lines, in the currency and in NPR', () => {
    const ok = budgets.ProjectBudgetDraftSchema.safeParse({
      currency: 'NPR',
      lines: [line('100.10'), line('200.25')],
      total: '300.35',
      totalNpr: '300.35',
    });
    expect(ok.success).toBe(true);
  });

  it('refuses a total off by a paisa, an NPR line that is not its own equivalent, and a negative line', () => {
    expect(
      budgets.ProjectBudgetDraftSchema.safeParse({
        currency: 'NPR',
        lines: [line('100.10'), line('200.25')],
        total: '300.36',
        totalNpr: '300.35',
      }).success,
    ).toBe(false);
    expect(
      budgets.ProjectBudgetDraftSchema.safeParse({
        currency: 'NPR',
        lines: [line('100.00', '101.00')],
        total: '100.00',
        totalNpr: '101.00',
      }).success,
    ).toBe(false);
    expect(
      budgets.ProjectBudgetDraftSchema.safeParse({
        currency: 'NPR',
        lines: [line('-1.00')],
        total: '-1.00',
        totalNpr: '-1.00',
      }).success,
    ).toBe(false);
  });

  it('keeps a USD budget consistent on its NPR equivalent', () => {
    expect(
      budgets.ProjectBudgetDraftSchema.safeParse({
        currency: 'USD',
        lines: [line('1000.00', '135000.00'), line('10.00', '1350.00')],
        total: '1010.00',
        totalNpr: '136350.00',
      }).success,
    ).toBe(true);
  });

  it('sends every budget to Management and above NPR 1,000,000 to the Founder band', () => {
    expect(budgets.budgetApprovalBand('5000.00')).toBe('management');
    expect(budgets.budgetApprovalBand('1000000.00')).toBe('management');
    expect(budgets.budgetApprovalBand('1000000.01')).toBe('founder');
  });

  it('names the approval request of an approved or superseded version (S1, US-208)', () => {
    const dto = {
      id: id(1),
      projectId: id(2),
      kind: 'baseline',
      revisionNo: 0,
      status: 'approved',
      currency: 'NPR',
      lines: [],
      total: '0.00',
      totalNpr: '0.00',
      varianceNpr: null,
      approvalRequestId: id(3),
      approvedAt: now,
      reason: null,
      version: 2,
    };
    expect(budgets.ProjectBudgetDtoSchema.safeParse(dto).success).toBe(true);
    for (const status of ['approved', 'superseded']) {
      expect(
        budgets.ProjectBudgetDtoSchema.safeParse({ ...dto, status, approvalRequestId: null })
          .success,
        status,
      ).toBe(false);
    }
    expect(
      budgets.ProjectBudgetDtoSchema.safeParse({
        ...dto,
        status: 'draft',
        approvalRequestId: null,
        approvedAt: null,
      }).success,
    ).toBe(true);
  });
});

describe('milestones (D-P5-06, carry-forward 5)', () => {
  it('creates a milestone hidden from the customer unless the caller shows it', () => {
    const parsed = milestones.CreateMilestoneBodySchema.parse({ title: 'Design sign-off' });
    expect(parsed.customerVisible).toBe(false);
    expect(milestones.MILESTONE_CUSTOMER_VISIBLE_DEFAULT).toBe(false);
    expect(
      milestones.CreateMilestoneBodySchema.parse({ title: 'Go-live', customerVisible: true })
        .customerVisible,
    ).toBe(true);
  });

  it('leaves customerVisible out of an edit that does not mention it', () => {
    const parsed = milestones.UpdateMilestoneBodySchema.parse({ expectedVersion: 2 });
    expect(parsed).not.toHaveProperty('customerVisible');
    expect('customerVisible' in parsed).toBe(false);
  });

  it('marks billable from delivery only with signed evidence, or a named waiver', () => {
    const base = {
      salesOrderId: id(1),
      scheduleLineSeq: 2,
      projectId: id(2),
      milestoneId: id(3),
      idempotencyKey: 'ms-3-uat',
    };
    expect(
      milestones.MarkBillableFromDeliverySchema.safeParse({
        ...base,
        trigger: 'uat_sign_off',
        evidenceDocumentIds: [id(4)],
        waiverApprovalRequestId: null,
      }).success,
    ).toBe(true);
    expect(
      milestones.MarkBillableFromDeliverySchema.safeParse({
        ...base,
        trigger: 'uat_sign_off',
        evidenceDocumentIds: [],
        waiverApprovalRequestId: null,
      }).success,
    ).toBe(false);
    expect(
      milestones.MarkBillableFromDeliverySchema.safeParse({
        ...base,
        trigger: 'waiver_approved',
        evidenceDocumentIds: [],
        waiverApprovalRequestId: null,
      }).success,
    ).toBe(false);
  });

  it("a plain order's delivery names no project or milestone", () => {
    const base = {
      salesOrderId: id(1),
      scheduleLineSeq: 2,
      projectId: id(2),
      milestoneId: id(3),
      idempotencyKey: 'ms-3-uat',
    };
    const plain = {
      ...base,
      projectId: null,
      milestoneId: null,
      trigger: 'delivery_acknowledged',
      evidenceDocumentIds: [id(4)],
      waiverApprovalRequestId: null,
    };
    expect(milestones.MarkBillableFromDeliverySchema.safeParse(plain).success).toBe(true);
    expect(
      milestones.MarkBillableFromDeliverySchema.safeParse({ ...plain, projectId: id(2) }).success,
    ).toBe(false);
    expect(
      milestones.MarkBillableFromDeliverySchema.safeParse({
        ...base,
        milestoneId: null,
        trigger: 'milestone_sign_off',
        evidenceDocumentIds: [id(4)],
        waiverApprovalRequestId: null,
      }).success,
    ).toBe(false);
    expect(
      milestones.MarkBillableFromDeliverySchema.safeParse({ ...plain, evidenceDocumentIds: [] })
        .success,
    ).toBe(false);
  });
});

describe('timesheets and cost rates (D-P5-03, D-P5-07, D-P5-11)', () => {
  it('accepts only the safe cost rate picker fields', () => {
    const person = { userId: id(1), displayName: 'Asha', role: 'Developer · Engineering' };
    expect(timesheets.CostRatePersonDtoSchema.parse(person)).toEqual(person);
    expect(timesheets.CostRatePersonDtoSchema.parse({ ...person, role: null }).role).toBeNull();
    expect(
      timesheets.CostRatePersonDtoSchema.safeParse({ ...person, email: 'a@example.test' }).success,
    ).toBe(false);
    expect(
      timesheets.CostRatePersonDtoSchema.safeParse({ ...person, hourlyRate: '500' }).success,
    ).toBe(false);
  });

  it('converts days with the workday hours, 8.0 and 4.0 by default', () => {
    const day = timesheets.DEFAULT_WORKDAY_HOURS;
    expect(timesheets.entryHours('full_day', '1', day)).toBe('8.00');
    expect(timesheets.entryHours('half_day', '1', day)).toBe('4.00');
    expect(timesheets.entryHours('hours', '2.5', day)).toBe('2.50');
    expect(timesheets.entryHours('full_day', '1', '7.5')).toBe('7.50');
    expect(timesheets.WorkdayHoursSchema.safeParse('0').success).toBe(false);
    expect(timesheets.WorkdayHoursSchema.safeParse('25').success).toBe(false);
  });

  it('rounds an odd-hundredth half day half up, as Postgres round(workday_hours / 2, 2) does', () => {
    // The database's timesheet_entries_hours_check computes the same values (packages/db/src/projects.test.ts).
    for (const [workday, half] of [
      ['8.03', '4.02'],
      ['7.05', '3.53'],
      ['7.25', '3.63'],
      ['0.01', '0.01'],
      ['23.99', '12.00'],
    ] as const) {
      expect(timesheets.entryHours('half_day', '1', workday), workday).toBe(half);
      expect(timesheets.entryHours('full_day', '1', workday), workday).toBe(
        Number(workday).toFixed(2),
      );
    }
    expect(timesheets.entryHours('hours', '0.25', '8.03')).toBe('0.25');
    expect(timesheets.entryHours('hours', '12', '8.03')).toBe('12.00');
  });

  const entry = {
    projectId: id(1),
    workDate: '2026-12-01',
    unit: 'hours',
    quantity: '3.5',
    billable: true,
    description: 'Site survey',
  };

  it('validates an entry: positive, at most a day of hours, one day unit per entry, with a description', () => {
    expect(timesheets.TimesheetEntryInputSchema.safeParse(entry).success).toBe(true);
    expect(
      timesheets.TimesheetEntryInputSchema.safeParse({ ...entry, quantity: '0' }).success,
    ).toBe(false);
    expect(
      timesheets.TimesheetEntryInputSchema.safeParse({ ...entry, quantity: '25' }).success,
    ).toBe(false);
    expect(
      timesheets.TimesheetEntryInputSchema.safeParse({ ...entry, unit: 'full_day', quantity: '2' })
        .success,
    ).toBe(false);
    expect(
      timesheets.TimesheetEntryInputSchema.safeParse({ ...entry, description: '' }).success,
    ).toBe(false);
  });

  it('locks a submitted entry until it is returned', () => {
    expect(timesheets.timesheetEntryEditable('draft')).toBe(true);
    expect(timesheets.timesheetEntryEditable('returned')).toBe(true);
    expect(timesheets.timesheetEntryEditable('submitted')).toBe(false);
    expect(timesheets.timesheetEntryEditable('approved')).toBe(false);
  });

  it('bulk-decides per entry, needs a reason to return, and refuses a repeated request', () => {
    const item = { approvalRequestId: id(7), expectedVersion: 1 };
    expect(
      timesheets.BulkTimesheetDecisionBodySchema.safeParse({ decision: 'approve', items: [item] })
        .success,
    ).toBe(true);
    expect(
      timesheets.BulkTimesheetDecisionBodySchema.safeParse({ decision: 'return', items: [item] })
        .success,
    ).toBe(false);
    expect(
      timesheets.BulkTimesheetDecisionBodySchema.safeParse({
        decision: 'approve',
        items: [item, item],
      }).success,
    ).toBe(false);
  });

  it('reports each bulk item, a refusal with its reason', () => {
    const parse = (result: unknown) =>
      timesheets.BulkTimesheetDecisionResultSchema.safeParse({ results: [result] }).success;
    expect(parse({ approvalRequestId: id(7), outcome: 'done' })).toBe(true);
    expect(
      parse({ approvalRequestId: id(7), outcome: 'refused', message: 'No cost rate is in force' }),
    ).toBe(true);
    expect(parse({ approvalRequestId: id(7), outcome: 'refused', message: 'x'.repeat(501) })).toBe(
      false,
    );
    expect(parse({ approvalRequestId: id(7), outcome: 'denied' })).toBe(false);
  });

  it('defaults the entry list to own entries and pages it', () => {
    expect(timesheets.ListTimesheetEntriesQuerySchema.parse({})).toMatchObject({ who: 'own' });
    expect(timesheets.ListTimesheetEntriesQuerySchema.safeParse({ who: 'everyone' }).success).toBe(
      false,
    );
    expect(timesheets.ListTimesheetEntriesQuerySchema.safeParse({ limit: '201' }).success).toBe(
      false,
    );
    expect(timesheets.DeleteTimesheetEntryQuerySchema.parse({ expectedVersion: '3' })).toEqual({
      expectedVersion: 3,
    });
    expect(
      timesheets.DeleteTimesheetEntryQuerySchema.safeParse({ expectedVersion: '0' }).success,
    ).toBe(false);
  });

  it('bounds the workday setting and its body', () => {
    expect(
      timesheets.UpdateWorkdaySettingsBodySchema.safeParse({ workdayHours: '7.50' }).success,
    ).toBe(true);
    expect(
      timesheets.UpdateWorkdaySettingsBodySchema.safeParse({ workdayHours: '25' }).success,
    ).toBe(false);
    expect(
      timesheets.WorkdaySettingsDtoSchema.safeParse({ workdayHours: '8.00', version: 0 }).success,
    ).toBe(true);
    // The version GET answers while the default applies can be sent back: "create it only if absent".
    const body = (expectedVersion: number) =>
      timesheets.UpdateWorkdaySettingsBodySchema.safeParse({
        workdayHours: '7.50',
        expectedVersion,
      }).success;
    expect(body(0)).toBe(true);
    expect(body(3)).toBe(true);
    expect(body(-1)).toBe(false);
    expect(body(1.5)).toBe(false);
  });

  it('picks the rate in force on a date from effective-dated rows', () => {
    const rows = [
      { effectiveFrom: '2026-01-01', effectiveTo: null, hourlyRate: '1000' },
      { effectiveFrom: '2026-07-01', effectiveTo: '2026-11-30', hourlyRate: '1200' },
      { effectiveFrom: '2026-12-15', effectiveTo: null, hourlyRate: '1300' },
    ];
    expect(timesheets.rateInForce(rows, '2025-12-31')).toBeNull();
    expect(timesheets.rateInForce(rows, '2026-03-01')?.hourlyRate).toBe('1000');
    expect(timesheets.rateInForce(rows, '2026-08-01')?.hourlyRate).toBe('1200');
    // The July row ended on 30 November, so 1 December falls back to the January row.
    expect(timesheets.rateInForce(rows, '2026-12-01')?.hourlyRate).toBe('1000');
    expect(timesheets.rateInForce(rows, '2026-12-15')?.hourlyRate).toBe('1300');
  });

  it('refuses a zero rate', () => {
    expect(
      timesheets.EmployeeCostRateInputSchema.safeParse({
        userId: id(1),
        effectiveFrom: '2026-12-01',
        currency: 'NPR',
        hourlyRate: '0',
      }).success,
    ).toBe(false);
  });

  it('takes optional billable rates of zero or more, and reports them as null when unset (0227)', () => {
    const rate = { userId: id(1), effectiveFrom: '2026-12-01', currency: 'NPR', hourlyRate: '500' };
    const input = timesheets.EmployeeCostRateInputSchema;
    expect(input.safeParse(rate).success).toBe(true);
    expect(
      input.safeParse({ ...rate, billableHourlyRate: '1250.5', billableDailyRate: '10000' })
        .success,
    ).toBe(true);
    expect(input.safeParse({ ...rate, billableHourlyRate: '0' }).success).toBe(true);
    expect(input.safeParse({ ...rate, billableHourlyRate: null }).success).toBe(true);
    expect(input.safeParse({ ...rate, billableHourlyRate: '-1' }).success).toBe(false);
    expect(input.safeParse({ ...rate, billableDailyRate: '1.1234567' }).success).toBe(false);

    const dto = {
      id: id(2),
      userId: id(1),
      effectiveFrom: '2026-12-01',
      effectiveTo: null,
      currency: 'NPR',
      hourlyRate: '500',
      dailyRate: null,
      billableHourlyRate: null,
      billableDailyRate: null,
      version: 1,
    };
    expect(timesheets.EmployeeCostRateDtoSchema.safeParse(dto).success).toBe(true);
    const { billableHourlyRate: _, ...withoutBillable } = dto;
    expect(timesheets.EmployeeCostRateDtoSchema.safeParse(withoutBillable).success).toBe(false);
  });

  it('takes a day rate only above zero, as employee_cost_rates_rates_check does', () => {
    const rate = { userId: id(1), effectiveFrom: '2026-12-01', currency: 'NPR', hourlyRate: '500' };
    const input = timesheets.EmployeeCostRateInputSchema;
    expect(input.safeParse({ ...rate, dailyRate: '4000' }).success).toBe(true);
    expect(input.safeParse({ ...rate, dailyRate: null }).success).toBe(true);
    expect(input.safeParse({ ...rate, dailyRate: '0' }).success).toBe(false);
    expect(input.safeParse({ ...rate, dailyRate: '0.000000' }).success).toBe(false);
    expect(input.safeParse({ ...rate, billableDailyRate: '0' }).success).toBe(false);
    expect(input.safeParse({ ...rate, billableDailyRate: null }).success).toBe(true);
    expect(input.safeParse({ ...rate, billableHourlyRate: '0' }).success).toBe(true);
    expect(input.safeParse({ ...rate, hourlyRate: '0' }).success).toBe(false);
  });

  it('carries the frozen billable figures on an entry only as optional cost fields (0227)', () => {
    const dto = {
      id: id(3),
      userId: id(1),
      projectId: id(4),
      workItemId: null,
      workDate: '2026-12-01',
      unit: 'hours',
      quantity: '4',
      hours: '4.00',
      billable: false,
      description: 'Review',
      status: 'approved',
      approvalRequestId: id(5),
      version: 3,
      updatedAt: now,
    };
    const schema = timesheets.TimesheetEntryDtoSchema;
    expect(schema.safeParse(dto).success).toBe(true);
    expect(
      schema.safeParse({
        ...dto,
        frozenCostRate: '500',
        computedCost: '2000.00',
        frozenBillableRate: '1250',
        computedBillableAmount: '0',
      }).success,
    ).toBe(true);
    expect(
      schema.safeParse({ ...dto, frozenBillableRate: null, computedBillableAmount: null }).success,
    ).toBe(true);
    expect(schema.safeParse({ ...dto, costCurrency: 'NPR', computedCost: '2000.00' }).success).toBe(
      true,
    );
    expect(schema.safeParse({ ...dto, costCurrency: null }).success).toBe(true);
    expect(schema.safeParse({ ...dto, costCurrency: 'EUR' }).success).toBe(false);
  });

  it('shapes a labour rollup, with per-currency figures optional (cost-gated)', () => {
    const rollup = {
      projectId: id(4),
      approvedHours: '12.00',
      billableHours: '8.00',
      nonBillableHours: '4.00',
      unpricedBillableHours: '1.50',
      pendingHours: '2.50',
      budget: {},
    };
    const schema = timesheets.ProjectLabourRollupDtoSchema;
    expect(schema.safeParse(rollup).success).toBe(true);
    const npr = {
      currency: 'NPR',
      labourCost: '6000.00',
      billableAmount: '10000.00',
      unpricedBillableHours: '1.50',
    };
    expect(
      schema.safeParse({
        ...rollup,
        currencies: [npr],
        budget: { budgetTotal: null, budgetCurrency: 'NPR' },
      }).success,
    ).toBe(true);
    expect(schema.safeParse({ ...rollup, currencies: [{ ...npr, currency: 'EUR' }] }).success).toBe(
      false,
    );
    // The total unpriced hours are cost-gated like `currencies`, so a rollup without them parses; but a currency
    // row always carries its own, since leaving them out there would read as zero.
    const { unpricedBillableHours: _, ...withoutUnpriced } = rollup;
    expect(schema.safeParse(withoutUnpriced).success).toBe(true);
    const { unpricedBillableHours: __, ...nprWithoutUnpriced } = npr;
    expect(schema.safeParse({ ...rollup, currencies: [nprWithoutUnpriced] }).success).toBe(false);
  });
});

describe('change requests (D-P5-08, carry-forward 2)', () => {
  it('needs a signed addendum above NPR 100,000 either way, an addition or a descope', () => {
    expect(changeRequests.requiresSignedAddendum('100000.00')).toBe(false);
    expect(changeRequests.requiresSignedAddendum('100000.01')).toBe(true);
    expect(changeRequests.requiresSignedAddendum('-100000.00')).toBe(false);
    expect(changeRequests.requiresSignedAddendum('-100000.01')).toBe(true);
    expect(changeRequests.requiresSignedAddendum('-2500000')).toBe(true);
    expect(changeRequests.requiresSignedAddendum('0')).toBe(false);
  });

  it('reads the direction from the sign', () => {
    expect(changeRequests.changeDirection('10.00')).toBe('addition');
    expect(changeRequests.changeDirection('-10.00')).toBe('descope');
    expect(changeRequests.changeDirection('0.00')).toBe('none');
  });

  it('builds approval facts on the magnitude, keeping the direction', () => {
    const facts = changeRequests.changeRequestApprovalFacts({
      nprEquivalent: '-150000.00',
      requesterIsFounder: true,
      projectId: id(1),
    });
    expect(facts).toEqual({
      amountNpr: '150000.00',
      direction: 'descope',
      pricing: 'priced',
      requiresSignedAddendum: true,
      requesterIsFounder: true,
      projectId: id(1),
    });
    expect(changeRequests.changeRequestApprovalBand('-150000.00')).toBe('management');
    const nonPriced = changeRequests.changeRequestApprovalFacts({
      nprEquivalent: null,
      requesterIsFounder: false,
      projectId: id(1),
    });
    expect(nonPriced).toMatchObject({
      amountNpr: '0.00',
      pricing: 'non_priced',
      direction: 'none',
    });
    expect(
      changeRequests.ChangeRequestApprovalFactsSchema.safeParse({
        ...facts,
        amountNpr: '-150000.00',
      }).success,
    ).toBe(false);
  });

  const assessment = {
    expectedVersion: 1,
    scopeImpact: 'Two more sites',
    effortHours: '40',
    timelineImpactDays: 10,
    budgetImpact: 'Labour and travel',
    pricing: 'priced',
    currency: 'NPR',
    amount: '-120000.00',
    nprEquivalent: '-120000.00',
    internalCostImpactNpr: '-80000.00',
    marginImpactPct: '-2.5',
  };

  it('distinguishes omitted assessment links and costs from explicit clears', () => {
    const { internalCostImpactNpr: _cost, marginImpactPct: _margin, ...visible } = assessment;
    expect(changeRequests.ChangeRequestAssessmentSchema.parse(visible)).toEqual(visible);
    const cleared = {
      ...visible,
      internalCostImpactNpr: null,
      marginImpactPct: null,
      revisedQuotationId: null,
    };
    expect(changeRequests.ChangeRequestAssessmentSchema.parse(cleared)).toEqual(cleared);
  });

  it('accepts a priced descope and refuses one without a price, with mismatched signs, or priced at zero', () => {
    expect(changeRequests.ChangeRequestAssessmentSchema.safeParse(assessment).success).toBe(true);
    expect(
      changeRequests.ChangeRequestAssessmentSchema.safeParse({ ...assessment, amount: null })
        .success,
    ).toBe(false);
    expect(
      changeRequests.ChangeRequestAssessmentSchema.safeParse({
        ...assessment,
        currency: 'USD',
        amount: '900.00',
      }).success,
    ).toBe(false);
    expect(
      changeRequests.ChangeRequestAssessmentSchema.safeParse({
        ...assessment,
        amount: '0',
        nprEquivalent: '0',
      }).success,
    ).toBe(false);
  });

  it('refuses a price on a non-priced request', () => {
    expect(
      changeRequests.ChangeRequestAssessmentSchema.safeParse({
        ...assessment,
        pricing: 'non_priced',
      }).success,
    ).toBe(false);
    expect(
      changeRequests.ChangeRequestAssessmentSchema.safeParse({
        ...assessment,
        pricing: 'non_priced',
        currency: null,
        amount: null,
        nprEquivalent: null,
      }).success,
    ).toBe(true);
  });
});

describe('UAT (US-215, D-P5-12)', () => {
  it('blocks on an open critical observation, or one marked waived without its approved waiver', () => {
    const observation = (
      severity: 'critical' | 'major',
      status: 'open' | 'waived' | 'fixed',
      waiverApprovalRequestId: string | null = null,
    ) => ({ severity, status, waiverApprovalRequestId });
    expect(uat.hasBlockingObservation([observation('critical', 'open')])).toBe(true);
    expect(uat.hasBlockingObservation([observation('critical', 'waived', id(9))])).toBe(false);
    expect(uat.hasBlockingObservation([observation('critical', 'waived')])).toBe(true);
    expect(uat.hasBlockingObservation([observation('critical', 'fixed')])).toBe(false);
    expect(uat.hasBlockingObservation([observation('major', 'open')])).toBe(false);
  });

  it('accepts with no observations, and needs observations to reject or accept with observations', () => {
    expect(
      uat.UatSignOffBodySchema.safeParse({ expectedVersion: 1, decision: 'accept' }).success,
    ).toBe(true);
    expect(
      uat.UatSignOffBodySchema.safeParse({ expectedVersion: 1, decision: 'reject' }).success,
    ).toBe(false);
    const observation = { severity: 'critical', description: 'Login fails' };
    expect(
      uat.UatSignOffBodySchema.safeParse({
        expectedVersion: 1,
        decision: 'accept_with_observations',
        observations: [observation],
      }).success,
    ).toBe(true);
    expect(
      uat.UatSignOffBodySchema.safeParse({
        expectedVersion: 1,
        decision: 'accept',
        observations: [observation],
      }).success,
    ).toBe(false);
  });

  it('refuses a negative waiver amount in the workflow facts', () => {
    const facts = {
      amountNpr: '1500000.00',
      requesterIsFounder: false,
      projectId: id(1),
      uatSessionId: id(2),
      criticalCount: 1,
    };
    expect(uat.UatWaiverApprovalFactsSchema.safeParse(facts).success).toBe(true);
    expect(
      uat.UatWaiverApprovalFactsSchema.safeParse({ ...facts, amountNpr: '-1.00' }).success,
    ).toBe(false);
  });

  it('asks to waive each named observation once (S3)', () => {
    const body = {
      expectedVersion: 1,
      observationIds: [id(1), id(2)],
      reason: 'Workaround agreed',
    };
    expect(uat.RequestUatWaiverBodySchema.safeParse(body).success).toBe(true);
    expect(
      uat.RequestUatWaiverBodySchema.safeParse({ ...body, observationIds: [id(1), id(1)] }).success,
    ).toBe(false);
    // The same UUID in another letter case is the same observation (Postgres compares uuid values).
    const lower = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    expect(
      uat.RequestUatWaiverBodySchema.safeParse({ ...body, observationIds: [lower] }).success,
    ).toBe(true);
    expect(
      uat.RequestUatWaiverBodySchema.safeParse({
        ...body,
        observationIds: [lower, lower.toUpperCase()],
      }).success,
    ).toBe(false);
  });
});

describe('project management (D-P5-04, D-P5-14)', () => {
  it('has the five state groups and five layouts, and a default state per group', () => {
    expect(pm.PM_STATE_GROUPS).toEqual([
      'backlog',
      'unstarted',
      'started',
      'completed',
      'cancelled',
    ]);
    expect(pm.PM_LAYOUTS).toEqual(['kanban', 'list', 'spreadsheet', 'calendar', 'gantt']);
    expect(pm.DEFAULT_PM_STATES.map((s) => s.group)).toEqual([...pm.PM_STATE_GROUPS]);
  });

  it('takes a fractional sort order and refuses zero, negative or non-finite ones', () => {
    expect(pm.PmSortOrderSchema.safeParse(65535.5).success).toBe(true);
    expect(pm.PmSortOrderSchema.safeParse(0).success).toBe(false);
    expect(pm.PmSortOrderSchema.safeParse(-1).success).toBe(false);
    expect(pm.PmSortOrderSchema.safeParse(Number.POSITIVE_INFINITY).success).toBe(false);
  });

  it('refuses a work item due before it starts, and leaves an edit without defaults', () => {
    expect(
      pm.CreatePmWorkItemBodySchema.safeParse({
        name: 'Cable trays',
        startDate: '2026-12-10',
        targetDate: '2026-12-01',
      }).success,
    ).toBe(false);
    const created = pm.CreatePmWorkItemBodySchema.parse({ name: 'Cable trays' });
    expect(created).toMatchObject({ priority: 'none', assigneeUserIds: [], labelIds: [] });
    const edit = pm.UpdatePmWorkItemBodySchema.parse({ expectedVersion: 1, name: 'Trays' });
    expect(Object.keys(edit).sort()).toEqual(['expectedVersion', 'name']);
  });

  it('allows only known filter properties on a saved view', () => {
    const display = {
      layout: 'gantt',
      groupBy: null,
      orderBy: 'sort_order',
      showSubItems: true,
    };
    expect(
      pm.CreatePmSavedViewBodySchema.safeParse({
        name: 'Mine',
        filters: { assignees: [id(1)] },
        displayFilters: display,
      }).success,
    ).toBe(true);
    expect(
      pm.CreatePmSavedViewBodySchema.safeParse({
        name: 'Costs',
        filters: { cost: ['1'] },
        displayFilters: display,
      }).success,
    ).toBe(false);
  });
});

describe('portal allowlists (US-217 to US-219, D-P5-13)', () => {
  const internalKeys = [
    'internalCostImpactNpr',
    'marginImpactPct',
    'effortHours',
    'scopeImpact',
    'budgetImpact',
    'nprEquivalent',
    'approvalRequestId',
  ];

  it('never carries internal cost, margin or assessment on a portal change request', () => {
    for (const key of internalKeys) {
      expect(portal.PORTAL_CHANGE_REQUEST_KEYS, key).not.toContain(key);
    }
  });

  const portalCr = {
    version: 1,
    id: id(1),
    number: 'CR-1',
    title: 'Two more sites',
    description: 'Extend',
    status: 'awaiting_your_approval',
    priced: true,
    currency: 'NPR',
    amount: '-120000.00',
    timelineImpactDays: 10,
    requiresSignedAddendum: true,
    createdAt: now,
  };

  it('requires a positive version on customer decisions', () => {
    const session = {
      id: id(2),
      title: 'Review',
      status: 'sent_to_customer',
      milestoneTitle: null,
      testCases: [],
      observations: [],
      documents: [],
      sentAt: null,
    };
    for (const version of [undefined, 0, 1]) {
      expect(portal.PortalChangeRequestSchema.safeParse({ ...portalCr, version }).success).toBe(
        version === 1,
      );
      expect(portal.PortalUatSessionSchema.safeParse({ ...session, version }).success).toBe(
        version === 1,
      );
    }
  });

  it('lists UAT package files with only the document id, file name and scan state', () => {
    const session = {
      version: 1,
      id: id(2),
      title: 'Review',
      status: 'sent_to_customer',
      milestoneTitle: null,
      testCases: [],
      observations: [],
      documents: [{ documentId: id(3), fileName: 'test-plan.pdf', scanned: false }],
      sentAt: null,
    };
    expect(portal.PortalUatSessionSchema.parse(session).documents).toEqual(session.documents);
    const { documents: _documents, ...withoutDocuments } = session;
    expect(portal.PortalUatSessionSchema.safeParse(withoutDocuments).success).toBe(false);
    for (const key of [
      'uploadedBy',
      'createdBy',
      'ownerType',
      'ownerId',
      'versionId',
      'scanEngine',
    ]) {
      const file = { ...session.documents[0], [key]: id(4) };
      expect(
        portal.PortalUatSessionSchema.safeParse({ ...session, documents: [file] }).success,
        key,
      ).toBe(false);
    }
  });

  it('refuses a portal change request that carries an internal field (no leak by spread)', () => {
    expect(portal.PortalChangeRequestSchema.safeParse(portalCr).success).toBe(true);
    for (const key of internalKeys) {
      expect(
        portal.PortalChangeRequestSchema.safeParse({ ...portalCr, [key]: '1.00' }).success,
        key,
      ).toBe(false);
    }
  });

  it('refuses a portal milestone carrying internal milestone fields', () => {
    const milestone = {
      id: id(2),
      title: 'Go-live',
      dueDate: null,
      status: 'planned',
      requiresCustomerSignOff: true,
      deliverables: [],
    };
    expect(portal.PortalProjectMilestoneSchema.safeParse(milestone).success).toBe(true);
    for (const key of [
      'customerVisible',
      'salesOrderScheduleLineSeq',
      'billableMarkedAt',
      'version',
    ]) {
      expect(
        portal.PortalProjectMilestoneSchema.safeParse({ ...milestone, [key]: null }).success,
        key,
      ).toBe(false);
    }
  });

  it('refuses a portal project summary carrying cost or margin', () => {
    const summary = {
      id: id(3),
      code: 'PRJ-1',
      name: 'Network refresh',
      status: 'in_progress',
      plannedStart: null,
      plannedEnd: null,
      progressPct: 40,
      projectManagerName: 'Asha',
    };
    expect(portal.PortalProjectSummarySchema.safeParse(summary).success).toBe(true);
    for (const key of ['budgetCostNpr', 'actualCostNpr', 'marginPct', 'contractValueNpr']) {
      expect(
        portal.PortalProjectSummarySchema.safeParse({ ...summary, [key]: '1' }).success,
        key,
      ).toBe(false);
    }
  });

  it('maps every staff status to a portal status, keeping Draft and Cancelled out (US-218)', () => {
    expect(Object.keys(portal.PORTAL_STATUS_BY_PROJECT_STATUS).sort()).toEqual(
      [...projects.PROJECT_STATUSES].sort(),
    );
    expect(portal.portalProjectStatusOf('awaiting_customer')).toBe('in_progress');
    expect(portal.portalProjectStatusOf('uat')).toBe('in_progress');
    expect(portal.portalProjectStatusOf('cancelled')).toBeNull();
    expect(portal.portalProjectStatusOf('draft')).toBeNull();
    expect(portal.portalProjectStatusOf('planned')).toBe('planned');
    expect(portal.portalProjectStatusOf('active')).toBe('in_progress');
    expect(portal.portalProjectStatusOf('on_hold')).toBe('on_hold');
    expect(portal.portalProjectStatusOf('completed')).toBe('completed');
    for (const status of projects.PROJECT_STATUSES) {
      const shown = portal.portalProjectStatusOf(status);
      if (shown !== null) {
        expect(portal.PortalProjectStatusSchema.safeParse(shown).success, status).toBe(true);
      }
    }
  });

  it('lets a customer admin give only customer portal roles, and never names the company in the body', () => {
    const invite = {
      givenName: 'Sita',
      familyName: 'Rai',
      email: 'sita@example.com',
      role: 'customer_user',
    };
    expect(portal.InvitePortalCompanyUserBodySchema.safeParse(invite).success).toBe(true);
    expect(
      portal.InvitePortalCompanyUserBodySchema.safeParse({ ...invite, role: 'customer_admin' })
        .success,
    ).toBe(true);
    for (const role of ['founder', 'finance', 'vendor_user']) {
      expect(
        portal.InvitePortalCompanyUserBodySchema.safeParse({ ...invite, role }).success,
        role,
      ).toBe(false);
    }
    expect(
      portal.InvitePortalCompanyUserBodySchema.safeParse({ ...invite, partyId: id(9) }).success,
    ).toBe(false);
  });

  it('needs a reason for a customer to reject a change request', () => {
    expect(
      portal.DecidePortalChangeRequestBodySchema.safeParse({
        expectedVersion: 1,
        decision: 'reject',
      }).success,
    ).toBe(false);
    expect(
      portal.DecidePortalChangeRequestBodySchema.safeParse({
        expectedVersion: 1,
        decision: 'approve',
      }).success,
    ).toBe(true);
  });
});
