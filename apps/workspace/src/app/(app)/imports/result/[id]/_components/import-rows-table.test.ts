import type { PartyImportRow } from '@bos/contracts';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('../actions', () => ({ resolveImportRowAction: vi.fn() }));

const { buildNearMatchGroups, sortImportRows } = await import('./import-rows-table');

const MATCH_ID = '44444444-4444-4444-8444-444444444444';

const match = {
  partyId: MATCH_ID,
  code: 'PTY-LEGACY-000002',
  legalName: 'Nepal Investment Mega Bank Limited (NIMB)',
  panVatNo: null,
  roles: ['customer' as const],
  reason: 'similar_name' as const,
};

const rows: PartyImportRow[] = [
  {
    line: 2,
    name: 'Clean Co',
    pan: '111111111',
    status: 'valid',
    issues: [],
    fields: { contact_name: 'Asha Rai', party_type: 'customer', country: 'NP' },
  },
  {
    line: 3,
    name: 'Dup Co',
    pan: null,
    status: 'duplicate',
    issues: [{ column: null, message: 'Already exists' }],
  },
  {
    line: 4,
    name: 'Bad Co',
    pan: null,
    status: 'error',
    issues: [{ column: 'legal_name', message: 'Required' }],
  },
  {
    line: 10,
    name: 'NMB Bank Limited',
    pan: null,
    status: 'valid',
    issues: [],
    nearMatches: [match],
    fields: { contact_name: 'Bimal Gurung', party_type: 'vendor', country: 'NP' },
  },
  {
    line: 15,
    name: 'Alpha Bank Ltd',
    pan: null,
    status: 'valid',
    issues: [],
    resolution: 'new',
    nearMatches: [match],
    fields: { contact_name: 'Sita Lama', party_type: 'customer', country: 'NP' },
  },
  {
    line: 20,
    name: '  nmb  bank limited ',
    pan: null,
    status: 'valid',
    issues: [],
    nearMatches: [match],
    fields: { contact_name: 'Kiran Thapa', party_type: 'partner', country: 'IN' },
  },
];

describe('buildNearMatchGroups', () => {
  it('groups duplicate near-match rows for the same org and picks the first line as primary', () => {
    const groups = buildNearMatchGroups(rows);
    expect(groups.get(10)).toEqual({
      primaryLine: 10,
      lines: [10, 20],
      matches: [match],
      tier: 0,
    });
    expect(groups.get(20)).toEqual({
      primaryLine: 10,
      lines: [10, 20],
      matches: [match],
      tier: 0,
    });
    expect(groups.get(15)).toEqual({ primaryLine: 15, lines: [15], matches: [match], tier: 1 });
    expect(groups.has(2)).toBe(false);
  });

  it('uses server-computed groupLine to include valid siblings without their own nearMatches', () => {
    const grouped: PartyImportRow[] = [
      {
        line: 129,
        name: 'NMB Bank Ltd',
        pan: '123456789',
        groupLine: 129,
        status: 'valid',
        issues: [],
        nearMatches: [match],
      },
      {
        line: 130,
        name: 'NMB Bank Limited',
        pan: null,
        groupLine: 129,
        status: 'valid',
        issues: [],
      },
    ];
    const groups = buildNearMatchGroups(grouped);
    expect(groups.get(129)).toEqual({
      primaryLine: 129,
      lines: [129, 130],
      matches: [match],
      tier: 0,
    });
    expect(groups.get(130)).toEqual({
      primaryLine: 129,
      lines: [129, 130],
      matches: [match],
      tier: 0,
    });
  });

  it('picks the first sibling with near matches as primary and unions distinct candidates across the group', () => {
    const secondMatch = {
      ...match,
      partyId: '55555555-5555-4555-8555-555555555555',
      code: 'PTY-LEGACY-000009',
      legalName: 'Other Candidate Co',
      reason: 'same_email_domain' as const,
    };
    const grouped: PartyImportRow[] = [
      { line: 10, name: 'Acme Pvt. Ltd.', pan: null, groupLine: 10, status: 'valid', issues: [] },
      {
        line: 11,
        name: 'Acme Limited',
        pan: null,
        groupLine: 10,
        status: 'valid',
        issues: [],
        nearMatches: [match],
      },
      {
        line: 12,
        name: 'Acme Ltd',
        pan: null,
        groupLine: 10,
        status: 'valid',
        issues: [],
        nearMatches: [match, secondMatch],
      },
    ];
    const groups = buildNearMatchGroups(grouped);
    expect(groups.get(10)).toEqual({
      primaryLine: 11,
      lines: [10, 11, 12],
      matches: [match, secondMatch],
      tier: 0,
    });
    expect(groups.get(11)).toEqual(groups.get(10));
    expect(groups.get(12)).toEqual(groups.get(10));
  });
});

describe('sortImportRows', () => {
  it('defaults to action order: unresolved near matches, resolved near matches, problems, duplicates, clean rows', () => {
    expect(sortImportRows(rows, 'action', 'asc').map((r) => r.line)).toEqual([10, 20, 15, 4, 3, 2]);
  });

  it('keeps created and error rows out of near-match action tiers even when nearMatches are retained', () => {
    const mixed: PartyImportRow[] = [
      { line: 2, name: 'Done Co', pan: null, status: 'created', issues: [], nearMatches: [match] },
      {
        line: 3,
        name: 'Failed Co',
        pan: null,
        status: 'error',
        issues: [{ column: null, message: 'Target missing' }],
        nearMatches: [match],
      },
      { line: 4, name: 'Pending Co', pan: null, status: 'valid', issues: [], nearMatches: [match] },
    ];
    expect(sortImportRows(mixed, 'action', 'asc').map((r) => r.line)).toEqual([4, 3, 2]);
  });

  it('sorts by line, name, contact name, problems and extra fields ascending and descending', () => {
    expect(sortImportRows(rows, 'line', 'asc').map((r) => r.line)).toEqual([2, 3, 4, 10, 15, 20]);
    expect(sortImportRows(rows, 'line', 'desc').map((r) => r.line)).toEqual([20, 15, 10, 4, 3, 2]);
    expect(sortImportRows(rows, 'name', 'asc')[0]?.line).toBe(15);
    expect(
      sortImportRows(rows, 'contact_name', 'asc')
        .map((r) => r.line)
        .slice(0, 4),
    ).toEqual([2, 10, 20, 15]);
    expect(
      sortImportRows(rows, 'problems', 'asc')
        .map((r) => r.line)
        .slice(0, 2),
    ).toEqual([3, 4]);
    expect(
      sortImportRows(rows, 'country', 'asc')
        .map((r) => r.line)
        .slice(0, 3),
    ).toEqual([20, 2, 10]);
  });
});
