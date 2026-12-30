import { describe, expect, it } from 'vitest';

import {
  formatDevMenuRole,
  formatWhoami,
  groupDevMenuAccounts,
  parseState,
  serializeState,
} from '@bos/dev-accounts/dev-menu-state';

const valid = {
  userId: 'u-1',
  tenantId: 't-1',
  organizationId: 'o-1',
  correlationId: 'c-1',
  orgKind: 'staff',
  roles: ['admin', 'viewer'],
};

describe('parseState', () => {
  it('defaults to closed and visible', () => {
    expect(parseState(null)).toEqual({ open: false, hidden: false });
  });

  it.each(['', 'not json', '{', 'null', '[]', '42', '"x"', '{"open":"yes","hidden":1}'])(
    'tolerates garbage %j',
    (raw) => {
      expect(parseState(raw)).toEqual({ open: false, hidden: false });
    },
  );

  it('reads known booleans and ignores other keys', () => {
    expect(parseState('{"open":true,"hidden":true,"extra":1}')).toEqual({
      open: true,
      hidden: true,
    });
    expect(parseState('{"open":true}')).toEqual({ open: true, hidden: false });
  });

  it('round-trips through serializeState', () => {
    const state = { open: true, hidden: false };
    expect(parseState(serializeState(state))).toEqual(state);
    expect(serializeState({ open: false, hidden: true })).toBe('{"open":false,"hidden":true}');
  });
});

describe('formatWhoami', () => {
  it('formats a valid body as labelled rows with roles joined', () => {
    expect(formatWhoami(valid)).toEqual({
      kind: 'ok',
      rows: [
        ['User', 'u-1'],
        ['Tenant', 't-1'],
        ['Organisation', 'o-1'],
        ['Org kind', 'staff'],
        ['Roles', 'admin, viewer'],
        ['Correlation ID', 'c-1'],
      ],
    });
  });

  it('shows "none" for an empty role list', () => {
    const view = formatWhoami({ ...valid, roles: [] });
    expect(view.kind === 'ok' && view.rows[4]).toEqual(['Roles', 'none']);
  });

  it('does not leak unknown keys', () => {
    const view = formatWhoami({ ...valid, secret: 'hunter2', accessToken: 'abc' });
    expect(JSON.stringify(view)).not.toContain('hunter2');
    expect(JSON.stringify(view)).not.toContain('abc');
    expect(view.kind === 'ok' && view.rows).toHaveLength(6);
  });

  it('reports signed-out for an error body', () => {
    expect(formatWhoami({ error: 'unauthenticated' })).toEqual({ kind: 'signed-out' });
  });

  it.each([null, undefined, 'text', 42, [], [valid], {}])('rejects non-object or empty %j', (v) => {
    expect(formatWhoami(v).kind).toBe('error');
  });

  it.each(['userId', 'tenantId', 'organizationId', 'correlationId', 'orgKind', 'roles'])(
    'rejects a body missing %s',
    (key) => {
      const body: Record<string, unknown> = { ...valid };
      delete body[key];
      expect(formatWhoami(body).kind).toBe('error');
    },
  );

  it('rejects wrong types and unknown org kinds', () => {
    expect(formatWhoami({ ...valid, userId: 7 }).kind).toBe('error');
    expect(formatWhoami({ ...valid, roles: 'admin' }).kind).toBe('error');
    expect(formatWhoami({ ...valid, roles: ['admin', 3] }).kind).toBe('error');
    expect(formatWhoami({ ...valid, orgKind: 'alien' }).kind).toBe('error');
    expect(formatWhoami({ ...valid, orgKind: 1 }).kind).toBe('error');
  });

  it('does not treat a full body with an error key as signed-out', () => {
    expect(formatWhoami({ ...valid, error: 'x' }).kind).toBe('ok');
  });
});

describe('groupDevMenuAccounts', () => {
  it('groups Founder first, then department and portal sections, and filters by name/email/role', () => {
    const accounts = [
      {
        id: '1',
        label: 'Mark Upton',
        login: 'sales@dev.bos.test',
        action: '/dev/api/accounts',
        role: 'sales',
      },
      {
        id: '2',
        label: 'Bo Strapper',
        login: 'founder@dev.bos.test',
        action: '/dev/api/accounts',
        role: 'founder',
      },
      {
        id: '3',
        label: 'Rich Moneyworth',
        login: 'finance@dev.bos.test',
        action: '/dev/api/accounts',
        role: 'finance',
      },
      {
        id: '4',
        label: 'Bea Buyer',
        login: 'customer@dev.bos.test',
        action: 'https://portal/dev/api/accounts',
        role: 'customer_user',
        portalKind: 'customer' as const,
      },
    ];
    const sections = groupDevMenuAccounts(accounts);
    expect(sections.map((s) => s.id)).toEqual(['founder', 'operations', 'commercial', 'portals']);
    expect(sections[0]!.accounts.map((a) => a.label)).toEqual(['Bo Strapper']);
    expect(groupDevMenuAccounts(accounts, 'finance').map((s) => s.id)).toEqual(['operations']);
    expect(formatDevMenuRole({ role: 'operations_head' })).toBe('Operations head');
  });

  it('preserves input order when accounts omit role and portalKind metadata', () => {
    const minimal = [
      { id: '123', label: 'Customer', login: 'c', action: '/dev/api/accounts' },
      { id: '456', label: 'Vendor', login: 'v', action: '/dev/api/accounts' },
    ];
    const sections = groupDevMenuAccounts(minimal);
    expect(sections).toHaveLength(1);
    expect(sections[0]!.id).toBe('all');
    expect(sections[0]!.accounts.map((a) => a.id)).toEqual(['123', '456']);
  });
});
