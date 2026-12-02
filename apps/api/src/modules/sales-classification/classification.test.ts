import { expect, it } from 'vitest';
import { gateIssues, resolveLines } from './classification';

it('allows unclassified mixed lines under required HS policy and refuses HS codes on them', () => {
  const line = { description: 'Installation', uom: 'job' };
  const policy = { mode: 'required' } as const;
  const lists = { activeHs: new Map<string, string>(), policy };
  expect(resolveLines('mixed', [line], lists)).toEqual({
    ok: true,
    lines: [{ uom: 'job', supplyKind: null, hsCode: null, hsDescription: null }],
  });
  expect(resolveLines('mixed', [{ ...line, hsCode: '1234' }], lists)).toEqual({
    ok: false,
    issues: [{ lineNo: 1, code: 'hs_code_not_allowed' }],
  });
  expect(gateIssues('authored', [{ lineNo: 1, supplyKind: null, hsCode: null }], policy)).toEqual(
    [],
  );
});
