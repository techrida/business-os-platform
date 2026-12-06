// Unit test of the reports hub rules: which entries a caller sees and how chart series keep currencies apart.
// No database.
// Run: pnpm --filter @bos/api exec vitest run src/modules/reports/reports.rules.test.ts
import type { AccessScope, Permission } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { ReportDefinition } from './report-definition';
import type { ReportLink } from './report-link';
import { listItemsFor, type ReportGroup, seriesByCurrency } from './reports.rules';

const principal = (grants: Permission[], status: Principal['status'] = 'active'): Principal => ({
  userId: '11111111-1111-4111-8111-111111111111',
  zitadelUserId: 'z-1',
  tenantId: '22222222-2222-4222-8222-222222222222',
  organizationId: '33333333-3333-4333-8333-333333333333',
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [],
  departmentId: null,
  status,
  grants: new Map(grants.map((g) => [g, 'all' as AccessScope])),
});

const pipeline: ReportDefinition = {
  key: 'pipeline',
  title: 'Pipeline',
  definition: 'Open deals.',
  group: 'commercial',
  permission: 'reports.commercial.read',
  groupByValues: ['stage', 'owner'],
  csvColumns: [],
  run: () => Promise.reject(new Error('not run here')),
};

const receivables: ReportLink = {
  key: 'receivables_aging',
  title: 'Receivables aging',
  definition: 'What customers owe.',
  group: 'billing',
  permission: 'ar.read',
  href: '/receivables/aging',
};

const definitions = new Map([[pipeline.key, pipeline]]);
const links = new Map([[receivables.key, receivables]]);
const groups = new Map<string, ReportGroup>([
  ['commercial', { key: 'commercial', heading: 'Commercial', order: 10 }],
  ['billing', { key: 'billing', heading: 'Billing', order: 20 }],
]);

describe('listItemsFor', () => {
  it('lists only entries the caller holds, ordered by group then title', () => {
    expect(listItemsFor(principal(['ar.read']), definitions, links, groups)).toEqual([
      {
        key: 'receivables_aging',
        title: 'Receivables aging',
        definition: 'What customers owe.',
        group: 'billing',
        groupHeading: 'Billing',
        canExport: false,
        href: '/receivables/aging',
      },
    ]);

    const both = listItemsFor(
      principal(['ar.read', 'reports.commercial.read', 'reports.export']),
      definitions,
      links,
      groups,
    );
    expect(both.map((i) => i.key)).toEqual(['pipeline', 'receivables_aging']);
    expect(both[0]).toMatchObject({ groupHeading: 'Commercial', canExport: true, href: null });
    expect(both[1]).toMatchObject({ canExport: false });
  });

  it('an inactive caller sees nothing', () => {
    const every = principal(['ar.read', 'reports.commercial.read', 'reports.export'], 'inactive');
    expect(listItemsFor(every, definitions, links, groups)).toEqual([]);
  });
});

describe('seriesByCurrency', () => {
  it('series never mix currencies', () => {
    const rows = [
      { group: 'Qualified', currency: 'NPR', value: '100.00' },
      { group: 'Qualified', currency: 'USD', value: '5.00' },
      { group: 'Negotiation', currency: 'NPR', value: '50.00' },
    ];
    const series = seriesByCurrency(
      rows,
      (r) => r.group,
      (r) => r.value,
      () => null,
    );
    expect(series.map((s) => [s.key, s.label, s.currency])).toEqual([
      ['NPR', 'NPR', 'NPR'],
      ['USD', 'USD', 'USD'],
    ]);
    expect(series[0]!.points.map((p) => p.y)).toEqual(['100.00', '50.00']);
    expect(series[0]!.points.map((p) => p.x)).toEqual(['Qualified', 'Negotiation']);
    expect(series[1]!.points.map((p) => p.y)).toEqual(['5.00']);
  });
});
