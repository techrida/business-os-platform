import {
  type AgingBucket,
  type AgingGroupBy,
  ArAgingReportSchema,
  InvoiceSettlementSchema,
} from '@bos/contracts';
import { Dec } from '@bos/money-rules';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  agingReport,
  contractAgingBucket,
  daysOverdue,
  kathmanduDay,
  settlementRow,
  type AgingItem,
  type AgingPromise,
} from './receivables.rules';

describe('contractAgingBucket', () => {
  it.each([
    ['2026-11-09', 'current'],
    ['2026-11-08', 'd1_15'],
    ['2026-10-25', 'd1_15'],
    ['2026-10-24', 'd16_30'],
    ['2026-10-10', 'd16_30'],
    ['2026-10-09', 'd31_60'],
    ['2026-09-10', 'd31_60'],
    ['2026-09-09', 'd61_90'],
    ['2026-08-11', 'd61_90'],
    ['2026-08-10', 'd91_plus'],
    ['2026-12-01', 'current'],
  ])('due %s, today 2026-11-09 -> %s', (due, bucket) => {
    expect(contractAgingBucket(due, '2026-11-09')).toBe(bucket);
  });
});

describe('daysOverdue', () => {
  it('is 0 before and on the due date and counts calendar days after it', () => {
    expect(daysOverdue('2026-11-10', '2026-11-09')).toBe(0);
    expect(daysOverdue('2026-11-09', '2026-11-09')).toBe(0);
    expect(daysOverdue('2026-10-09', '2026-11-09')).toBe(31);
  });
});

describe('kathmanduDay', () => {
  it('takes the calendar day in Asia/Kathmandu (UTC+05:45)', () => {
    expect(kathmanduDay(new Date('2026-11-08T18:14:00Z'))).toBe('2026-11-08');
    expect(kathmanduDay(new Date('2026-11-08T18:15:00Z'))).toBe('2026-11-09');
  });
});

const invoice = {
  invoiceId: '00000000-0000-4000-8000-000000000001',
  number: 'INV-2083/84-00001',
  kind: 'tax_invoice' as const,
  customerId: '00000000-0000-4000-8000-000000000002',
  currency: 'NPR' as const,
  issueDate: '2026-11-01',
  dueDate: '2026-12-01',
  total: '1000.00',
};

describe('settlementRow', () => {
  it('is unpaid with nothing allocated', () => {
    const row = settlementRow({ ...invoice, allocated: '0', credited: '0' }, '2026-11-09');
    expect(InvoiceSettlementSchema.parse(row)).toMatchObject({
      allocatedAmount: '0.00',
      openAmount: '1000.00',
      daysOverdue: 0,
      settlement: 'unpaid',
    });
  });

  it('is partly paid, then paid, as payments are allocated', () => {
    expect(
      settlementRow({ ...invoice, allocated: '300', credited: '0' }, '2026-11-09'),
    ).toMatchObject({ allocatedAmount: '300.00', openAmount: '700.00', settlement: 'partly_paid' });
    expect(
      settlementRow({ ...invoice, allocated: '1000', credited: '0' }, '2026-11-09'),
    ).toMatchObject({ openAmount: '0.00', settlement: 'paid' });
  });

  it('separates credit-note settlement from payments', () => {
    const row = settlementRow({ ...invoice, allocated: '400', credited: '400' }, '2026-11-09');
    expect(row).toMatchObject({
      allocatedAmount: '0.00',
      openAmount: '600.00',
      settlement: 'unpaid',
    });
    expect(
      settlementRow({ ...invoice, allocated: '1000', credited: '1000' }, '2026-11-09').settlement,
    ).toBe('credited');
  });

  it('is overdue after the due date and falls back to the issue date without one', () => {
    expect(
      settlementRow({ ...invoice, allocated: '0', credited: '0' }, '2026-12-05'),
    ).toMatchObject({ settlement: 'overdue', daysOverdue: 4 });
    expect(
      settlementRow({ ...invoice, dueDate: null, allocated: '0', credited: '0' }, '2026-11-03'),
    ).toMatchObject({ dueDate: null, settlement: 'overdue', daysOverdue: 2 });
  });
});

describe('agingReport', () => {
  const a = '00000000-0000-4000-8000-0000000000aa';
  const b = '00000000-0000-4000-8000-0000000000bb';

  it('buckets per customer and currency and totals per currency, never across currencies', () => {
    const report = agingReport(
      [
        {
          customerId: b,
          customerName: 'Beta',
          currency: 'NPR',
          openAmount: '100.00',
          dueDate: '2026-11-20',
          projectId: null,
          projectName: null,
          hasOpenHold: false,
        },
        {
          customerId: a,
          customerName: 'Acme',
          currency: 'NPR',
          openAmount: '250.50',
          dueDate: '2026-11-01',
          projectId: null,
          projectName: null,
          hasOpenHold: false,
        },
        {
          customerId: a,
          customerName: 'Acme',
          currency: 'NPR',
          openAmount: '49.50',
          dueDate: '2026-07-01',
          projectId: null,
          projectName: null,
          hasOpenHold: false,
        },
        {
          customerId: a,
          customerName: 'Acme',
          currency: 'USD',
          openAmount: '10.00',
          dueDate: '2026-09-30',
          projectId: null,
          projectName: null,
          hasOpenHold: false,
        },
      ],
      '2026-11-09',
    );
    expect(ArAgingReportSchema.parse(report)).toEqual({
      asOf: '2026-11-09',
      groupBy: 'customer',
      rows: [
        {
          customerId: a,
          customerName: 'Acme',
          currency: 'NPR',
          buckets: {
            current: '0.00',
            d1_15: '250.50',
            d16_30: '0.00',
            d31_60: '0.00',
            d61_90: '0.00',
            d91_plus: '49.50',
          },
          totalOpen: '300.00',
          promiseMissed: false,
          promiseMissedOn: null,
          promiseMissedInvoice: null,
          openPromiseDate: null,
          openPromiseInvoice: null,
          projectId: null,
          projectName: null,
          hasOpenHold: false,
          missedPromises: 0,
        },
        {
          customerId: a,
          customerName: 'Acme',
          currency: 'USD',
          buckets: {
            current: '0.00',
            d1_15: '0.00',
            d16_30: '0.00',
            d31_60: '10.00',
            d61_90: '0.00',
            d91_plus: '0.00',
          },
          totalOpen: '10.00',
          promiseMissed: false,
          promiseMissedOn: null,
          promiseMissedInvoice: null,
          openPromiseDate: null,
          openPromiseInvoice: null,
          projectId: null,
          projectName: null,
          hasOpenHold: false,
          missedPromises: 0,
        },
        {
          customerId: b,
          customerName: 'Beta',
          currency: 'NPR',
          buckets: {
            current: '100.00',
            d1_15: '0.00',
            d16_30: '0.00',
            d31_60: '0.00',
            d61_90: '0.00',
            d91_plus: '0.00',
          },
          totalOpen: '100.00',
          promiseMissed: false,
          promiseMissedOn: null,
          promiseMissedInvoice: null,
          openPromiseDate: null,
          openPromiseInvoice: null,
          projectId: null,
          projectName: null,
          hasOpenHold: false,
          missedPromises: 0,
        },
      ],
      totals: [
        {
          currency: 'NPR',
          buckets: {
            current: '100.00',
            d1_15: '250.50',
            d16_30: '0.00',
            d31_60: '0.00',
            d61_90: '0.00',
            d91_plus: '49.50',
          },
          totalOpen: '400.00',
        },
        {
          currency: 'USD',
          buckets: {
            current: '0.00',
            d1_15: '0.00',
            d16_30: '0.00',
            d31_60: '10.00',
            d61_90: '0.00',
            d91_plus: '0.00',
          },
          totalOpen: '10.00',
        },
      ],
    });
  });

  it('flags the latest missed promise and the earliest open one per row, each with its invoice (F1-Q33)', () => {
    const item = (customerId: string, currency: 'NPR' | 'USD') => ({
      customerId,
      customerName: customerId === a ? 'Acme' : 'Beta',
      currency,
      openAmount: '10.00',
      dueDate: '2026-11-01',
      projectId: null,
      projectName: null,
      hasOpenHold: false,
    });
    const inv = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
    const promise = (
      customerId: string,
      currency: 'NPR' | 'USD',
      status: 'open' | 'missed',
      promisedDate: string,
      n: number,
    ) => ({
      customerId,
      currency,
      projectId: null,
      status,
      promisedDate,
      invoiceId: inv(n),
      invoiceNumber: `INV-2083/84-000${String(n).padStart(2, '0')}`,
    });
    const ref = (n: number) => ({
      id: inv(n),
      number: `INV-2083/84-000${String(n).padStart(2, '0')}`,
    });
    const report = agingReport([item(a, 'NPR'), item(a, 'USD'), item(b, 'NPR')], '2026-11-09', [
      promise(a, 'USD', 'missed', '2026-11-03', 1),
      promise(a, 'USD', 'missed', '2026-11-05', 2),
      promise(a, 'USD', 'open', '2026-11-25', 3),
      promise(a, 'USD', 'open', '2026-11-12', 5),
      // Same day as invoice 5: the lower invoice number wins, whatever the order.
      promise(a, 'USD', 'open', '2026-11-12', 4),
      promise(b, 'NPR', 'open', '2026-11-30', 6),
      // Beta's USD key has no open item, so it adds no row of its own.
      promise(b, 'USD', 'missed', '2026-11-06', 7),
    ]);
    expect(
      ArAgingReportSchema.parse(report).rows.map((r) => [
        r.customerName,
        r.currency,
        r.promiseMissed,
        r.promiseMissedOn,
        r.promiseMissedInvoice,
        r.openPromiseDate,
        r.openPromiseInvoice,
      ]),
    ).toEqual([
      ['Acme', 'NPR', false, null, null, null, null],
      ['Acme', 'USD', true, '2026-11-05', ref(2), '2026-11-12', ref(4)],
      ['Beta', 'NPR', false, null, null, '2026-11-30', ref(6)],
    ]);
  });

  it('is empty with nothing open', () => {
    expect(agingReport([], '2026-11-09')).toEqual({
      asOf: '2026-11-09',
      groupBy: 'customer',
      rows: [],
      totals: [],
    });
  });
});

describe('aging groups', () => {
  const a = '00000000-0000-4000-8000-0000000000aa';
  const b = '00000000-0000-4000-8000-0000000000bb';
  const p1 = '00000000-0000-4000-8000-0000000000c1';
  const item = (
    customerId: string,
    openAmount: string,
    over: Partial<AgingItem> = {},
  ): AgingItem => ({
    customerId,
    customerName: customerId === a ? 'A' : 'B',
    currency: 'NPR',
    openAmount,
    dueDate: '2026-11-01',
    projectId: null,
    projectName: null,
    hasOpenHold: false,
    ...over,
  });
  const promise = (
    customerId: string,
    status: 'open' | 'missed',
    n: number,
    over: Partial<AgingPromise> = {},
  ): AgingPromise => ({
    customerId,
    currency: 'NPR',
    projectId: null,
    status,
    promisedDate: '2026-11-05',
    invoiceId: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
    invoiceNumber: `INV-2083/84-000${String(n).padStart(2, '0')}`,
    ...over,
  });
  it('groups one customer by project with a No project row, and the project rows add up to the customer row', () => {
    const rollout = { projectId: p1, projectName: 'Rollout' };
    const items = [item(a, '100.00', rollout), item(a, '50.00', rollout), item(a, '30.00')];
    const byProject = ArAgingReportSchema.parse(agingReport(items, '2026-11-09', [], 'project'));
    expect(byProject.groupBy).toBe('project');
    expect(byProject.rows.map((r) => [r.projectId, r.projectName, r.totalOpen])).toEqual([
      [p1, 'Rollout', '150.00'],
      [null, null, '30.00'],
    ]);
    const byCustomer = ArAgingReportSchema.parse(agingReport(items, '2026-11-09', [], 'customer'));
    expect(byCustomer.rows.map((r) => [r.projectId, r.totalOpen])).toEqual([[null, '180.00']]);
    const sum = byProject.rows.reduce((acc, r) => acc.plus(r.totalOpen), new Dec(0));
    expect(sum.toFixed(2)).toBe(byCustomer.rows[0]?.totalOpen);
  });
  it('sorts by currency first when grouped by currency', () => {
    const report = agingReport(
      [item(a, '10.00', { currency: 'USD' }), item(b, '20.00'), item(a, '30.00')],
      '2026-11-09',
      [],
      'currency',
    );
    expect(report.groupBy).toBe('currency');
    expect(report.rows.map((r) => [r.customerName, r.currency])).toEqual([
      ['A', 'NPR'],
      ['B', 'NPR'],
      ['A', 'USD'],
    ]);
  });
  it('refuses a groupBy outside customer, project and currency instead of calling an inherited method', () => {
    const items = [item(a, '10.00'), item(b, '20.00')];
    for (const groupBy of ['constructor', 'toString', 'unknown']) {
      expect(() => agingReport(items, '2026-11-09', [], groupBy as AgingGroupBy)).toThrow(
        `Unknown aging groupBy: ${groupBy}`,
      );
    }
  });
  it('puts each band edge in the right band', () => {
    const edges: [string, AgingBucket][] = [
      ['2026-10-25', 'd1_15'],
      ['2026-10-24', 'd16_30'],
      ['2026-10-10', 'd16_30'],
      ['2026-10-09', 'd31_60'],
      ['2026-09-10', 'd31_60'],
      ['2026-09-09', 'd61_90'],
      ['2026-08-11', 'd61_90'],
      ['2026-08-10', 'd91_plus'],
      ['2026-11-09', 'current'],
    ];
    for (const [dueDate, band] of edges) {
      const [row] = agingReport([item(a, '1.00', { dueDate })], '2026-11-09').rows;
      expect([dueDate, row?.buckets[band]]).toEqual([dueDate, '1.00']);
    }
  });
  it('counts the missed promises of a row', () => {
    const report = agingReport(
      [item(a, '10.00'), item(b, '10.00'), item(b, '5.00', { currency: 'USD' })],
      '2026-11-09',
      [
        promise(a, 'missed', 1),
        promise(a, 'missed', 2),
        promise(a, 'open', 3),
        promise(b, 'missed', 4),
      ],
    );
    expect(report.rows.map((r) => [r.customerName, r.currency, r.missedPromises])).toEqual([
      ['A', 'NPR', 2],
      ['B', 'NPR', 1],
      ['B', 'USD', 0],
    ]);
  });
  it('keeps promise flags per project row', () => {
    const report = agingReport(
      [item(a, '10.00', { projectId: p1, projectName: 'Rollout' }), item(a, '20.00')],
      '2026-11-09',
      [promise(a, 'missed', 1, { projectId: p1 })],
      'project',
    );
    expect(report.rows.map((r) => [r.projectId, r.promiseMissed, r.missedPromises])).toEqual([
      [p1, true, 1],
      [null, false, 0],
    ]);
  });
  it('marks a row on hold when any of its items is', () => {
    const report = agingReport(
      [item(a, '10.00'), item(a, '20.00', { hasOpenHold: true }), item(b, '5.00')],
      '2026-11-09',
    );
    expect(report.rows.map((r) => [r.customerName, r.hasOpenHold])).toEqual([
      ['A', true],
      ['B', false],
    ]);
  });
});

describe.each(['UTC', 'Asia/Kathmandu', 'America/New_York'])(
  'aging bands in three time zones (%s)',
  (zone) => {
    let saved: string | undefined;
    beforeAll(() => {
      saved = process.env.TZ;
      process.env.TZ = zone;
    });
    afterAll(() => {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    });

    it('bands the same in three time zones', () => {
      const asOf = kathmanduDay(new Date('2026-11-08T18:20:00Z'));
      expect(asOf).toBe('2026-11-09');
      const report = agingReport(
        [
          {
            customerId: '00000000-0000-4000-8000-0000000000aa',
            customerName: 'A',
            currency: 'NPR',
            openAmount: '10.00',
            dueDate: '2026-10-24',
            projectId: null,
            projectName: null,
            hasOpenHold: false,
          },
        ],
        asOf,
      );
      expect(report.rows[0]?.buckets.d16_30).toBe('10.00');
    });
  },
);
