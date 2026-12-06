import type { TdsRegisterDto } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

// F20: the CSV of one TDS register. The export asks with export=1, which api-tax sends as the API's POST export so it writes the audit row.

vi.mock('server-only', () => ({}));
const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock('@/lib/session', () => auth);
const grants = vi.hoisted(() => ({ held: new Set<string>(['tax.register.read']) }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(new Map([...grants.held].map((p) => [p, 'all']))),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
const api = vi.hoisted(() => ({ getTdsRegister: vi.fn() }));
vi.mock('@/lib/api-tax', () => api);

const { GET } = await import('./route');
const session: Session = {
  id: 'session',
  sub: 'user',
  orgId: 'entity',
  orgKind: 'staff',
  roles: ['accountant'],
  accessToken: 'test-token',
  accessExp: 1,
  createdAt: 1,
  lastSeenAt: 1,
};
const period = { from: '2026-11-01', to: '2026-11-30' };
const dto: TdsRegisterDto = {
  ...period,
  rows: [
    {
      date: '2026-11-09',
      party: { id: '11111111-1111-4111-8111-111111111111', name: 'Himal Traders' },
      pan: '123456789',
      documentNumber: 'BILL-2083-0001',
      withholdingCode: 'TDS_SERVICE',
      ratePercent: '1.5',
      baseNpr: '10000.00',
      tdsNpr: '150.00',
      paidNpr: '0.00',
      sourceType: 'vendor_bill',
      sourceId: '11111111-1111-4111-8111-111111111111',
    },
  ],
  totalBaseNpr: '10000.00',
  totalTdsNpr: '150.00',
  reviewed: true,
};
const request = (query: string) => new Request(`https://workspace.example/tax/tds/export?${query}`);

beforeEach(() => {
  vi.clearAllMocks();
  grants.held = new Set(['tax.register.read']);
  auth.getSession.mockResolvedValue(session);
  api.getTdsRegister.mockResolvedValue(dto);
});

describe('the TDS register export', () => {
  it('returns the CSV with export=1 and a file name', async () => {
    const response = await GET(request('register=deducted&from=2026-11-01&to=2026-11-30'));
    expect(api.getTdsRegister).toHaveBeenCalledExactlyOnceWith(session, 'deducted', {
      ...period,
      export: '1',
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('content-disposition')).toContain(
      'tds-deducted-2026-11-01-2026-11-30.csv',
    );
    const lines = (await response.text()).replace(/^\uFEFF/, '').split('\r\n');
    expect(lines[0]).toBe(
      '"Date","Vendor","PAN","Bill","Code","Rate (%)","Base (NPR)","TDS (NPR)","Deposited (NPR)"',
    );
    const last = lines.filter((line) => line !== '').at(-1);
    expect(last).toMatch(/^"Total"/);
    expect(last).toBe('"Total","","","","","","10000.00","150.00",""');
  });

  it('puts the not-reviewed line first and refuses a person without the grant', async () => {
    api.getTdsRegister.mockResolvedValue({ ...dto, reviewed: false });
    const response = await GET(request('register=withheld&from=2026-11-01&to=2026-11-30'));
    expect(api.getTdsRegister).toHaveBeenCalledWith(session, 'withheld', {
      ...period,
      export: '1',
    });
    const text = (await response.text()).replace(/^\uFEFF/, '');
    expect(text.split('\r\n')[0]).toBe('"Not reviewed by an accountant"');
    expect(text.split('\r\n')[1]).toContain('"Customer"');

    vi.clearAllMocks();
    grants.held = new Set(['payables.bill.read']);
    const denied = await GET(request('register=deducted&from=2026-11-01&to=2026-11-30'));
    expect(denied.status).toBe(403);
    expect(api.getTdsRegister).not.toHaveBeenCalled();
  });
});
