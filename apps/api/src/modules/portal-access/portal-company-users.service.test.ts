import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type Scope,
  type PortalCompanyUser,
} from '@bos/contracts';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import { FakeSignOutMarks } from '../../platform/users/users.fakes';
import {
  portalLoginPolicy,
  ZitadelNotConfiguredError,
} from '../../platform/users/zitadel-admin.client';
import { FAKE_PORTAL_URL, FakePortalZitadel } from './test/portal-company-users.fake';
import { PortalCompanyUsersService } from './portal-company-users.service';
import {
  type CompanyUser,
  type CompanyUsersSession,
  type PortalCompanyUsersStore,
} from './portal-company-users.store';

const scope = { tenantId: 'tenant', organizationId: 'entity' };
const org = { idpOrgId: 'app-org', zitadelOrgId: 'z-org' };
const admin = {
  dto: {
    id: 'admin',
    displayName: 'Admin',
    email: 'admin@acme.test',
    role: 'customer_admin',
    status: 'active',
    invitedAt: null,
    lastLoginAt: null,
  },
  zitadelUserId: 'z-admin',
  status: 'active',
} satisfies CompanyUser;
const colleague = {
  dto: { ...admin.dto, id: 'colleague', role: 'customer_user', email: 'colleague@acme.test' },
  zitadelUserId: 'z-colleague',
  status: 'active',
} satisfies CompanyUser;
const body = {
  givenName: 'Dev',
  familyName: 'Sharma',
  email: 'dev@acme.test',
  role: 'customer_user',
} as const;

let p: Principal;
let service: PortalCompanyUsersService;
let signOuts: FakeSignOutMarks;
let z: FakePortalZitadel;
let records: CompanyUser[];
let session: {
  org: typeof org;
  list: ReturnType<typeof vi.fn>;
  replay: ReturnType<typeof vi.fn>;
  requested: ReturnType<typeof vi.fn>;
  isMirrored: ReturnType<typeof vi.fn>;
  finishInvite: ReturnType<typeof vi.fn>;
  finishUpdate: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  p = {
    ...scope,
    userId: admin.dto.id,
    zitadelUserId: admin.zitadelUserId,
    orgKind: 'customer',
    partyId: 'party',
    idpOrgId: org.idpOrgId,
    roles: ['customer_admin'],
    departmentId: null,
    status: 'active',
    grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.customer_admin)) as Map<
      Permission,
      Scope
    >,
  };
  records = [admin, colleague];
  z = new FakePortalZitadel();
  for (const user of records) {
    z.users.set(user.zitadelUserId, {
      id: user.zitadelUserId,
      orgId: org.zitadelOrgId,
      email: user.dto.email,
      status: user.status,
      displayName: user.dto.displayName,
      createdAt: null,
    });
    z.grants.set(user.zitadelUserId, [user.dto.role]);
    z.enrolled.add(user.zitadelUserId);
  }
  session = {
    org,
    list: vi.fn(() => Promise.resolve(records)),
    replay: vi.fn(() => Promise.resolve(null)),
    requested: vi.fn(() => Promise.resolve()),
    isMirrored: vi.fn((id: string) => Promise.resolve(records.some((r) => r.zitadelUserId === id))),
    finishInvite: vi.fn(() => Promise.resolve({ status: 201, response: { id: 'new' } })),
    finishUpdate: vi.fn(
      (user: CompanyUser, role: PortalCompanyUser['role'], status: CompanyUser['status']) => {
        const dto = {
          ...user.dto,
          role,
          status: status === 'inactive' ? ('disabled' as const) : status,
        };
        records = records.map((r) => (r.dto.id === user.dto.id ? { ...r, dto, status } : r));
        return Promise.resolve(dto);
      },
    ),
  };
  const store = {
    company: vi.fn(() => Promise.resolve(session)),
    mutate: vi.fn((_caller: unknown, fn: (s: CompanyUsersSession) => Promise<unknown>) =>
      fn(session as unknown as CompanyUsersSession),
    ),
  } as unknown as PortalCompanyUsersStore;
  signOuts = new FakeSignOutMarks();
  service = new PortalCompanyUsersService(
    store,
    z.asClient(),
    {
      current: () => ({
        scope,
        actor: { kind: 'user', id: p.userId, correlationId: 'corr' },
        principal: p,
      }),
    },
    signOuts,
  );
});

describe('company user management', () => {
  it('requires the manage permission for all three methods', async () => {
    p = { ...p, roles: ['customer_user'], grants: new Map() };
    await expect(service.list()).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.invite(body, 'key')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.update(colleague.dto.id, { role: 'customer_admin' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(z.calls).toEqual([]);
  });

  it('pins login policy and both project roles before the user grant, invites and mirrors', async () => {
    await service.invite(body, 'key');
    expect(z.calls).toEqual([
      'ensureOrgLoginPolicy',
      'ensureProjectGrant',
      'findHumanByUsername',
      'createHuman',
      'setGrants',
      'sendInviteCode',
    ]);
    expect(z.policies).toEqual([
      { orgId: org.zitadelOrgId, patch: portalLoginPolicy(FAKE_PORTAL_URL) },
    ]);
    expect(z.projectGrants).toEqual([
      { orgId: org.zitadelOrgId, roles: ['customer_user', 'customer_admin'] },
    ]);
    expect(z.setGrantsCalls.at(-1)).toMatchObject({
      orgId: org.zitadelOrgId,
      roles: ['customer_user'],
    });
    expect(z.invites).toEqual([z.setGrantsCalls.at(-1)!.userId]);
    expect(session.finishInvite).toHaveBeenCalledWith(
      'key',
      { ...body, partyId: p.partyId },
      expect.objectContaining({ role: body.role, status: 'invited', email: body.email }),
    );
  });

  it('re-sends the invite to an unmirrored ZITADEL user who never enrolled, and mirrors them invited', async () => {
    // An earlier invite created the person in ZITADEL, then died before the database write.
    z.users.set('z-orphan', {
      id: 'z-orphan',
      orgId: org.zitadelOrgId,
      email: body.email,
      status: 'active',
      displayName: 'Dev Sharma',
      createdAt: null,
    });

    await service.invite(body, 'key');

    expect(z.calls).not.toContain('createHuman');
    expect(z.invites).toEqual(['z-orphan']);
    expect(session.finishInvite).toHaveBeenCalledWith(
      'key',
      { ...body, partyId: p.partyId },
      expect.objectContaining({ zitadelUserId: 'z-orphan', status: 'invited' }),
    );
  });

  it('sends no invite to an unmirrored ZITADEL user who already enrolled, and mirrors them active', async () => {
    z.users.set('z-enrolled', {
      id: 'z-enrolled',
      orgId: org.zitadelOrgId,
      email: body.email,
      status: 'active',
      displayName: 'Dev Sharma',
      createdAt: null,
    });
    z.enrolled.add('z-enrolled');

    await service.invite(body, 'key');

    expect(z.invites).toEqual([]);
    expect(session.finishInvite).toHaveBeenCalledWith(
      'key',
      { ...body, partyId: p.partyId },
      expect.objectContaining({ zitadelUserId: 'z-enrolled', status: 'active' }),
    );
  });

  it('rejects changing role by re-inviting an existing admin', async () => {
    await expect(service.invite({ ...body, email: admin.dto.email }, 'key')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(z.setGrantsCalls).toEqual([]);
  });

  it('hides a user not in the scoped company list', async () => {
    await expect(service.update('foreign', { status: 'disabled' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(z.statusCalls).toEqual([]);
  });

  it('changes provider role and status and mirrors the new values', async () => {
    await service.update(colleague.dto.id, { role: 'customer_admin', status: 'disabled' });
    expect(z.setGrantsCalls).toEqual([
      { userId: colleague.zitadelUserId, orgId: org.zitadelOrgId, roles: ['customer_admin'] },
    ]);
    expect(z.statusCalls).toEqual(['deactivate:z-colleague']);
    expect(session.finishUpdate).toHaveBeenCalledWith(
      colleague,
      'customer_admin',
      'inactive',
      expect.any(Array),
    );
  });

  it('signs a disabled colleague out of every portal session (PROD-U37)', async () => {
    await service.update(colleague.dto.id, { status: 'disabled' });
    expect(signOuts.signedOut).toEqual([colleague.zitadelUserId]);
  });

  it('signs an enabled colleague out before ZITADEL reopens them, and enables nobody when that fails', async () => {
    const disabled = { ...colleague, status: 'inactive' as const };
    records = [admin, disabled];
    z.users.get(colleague.zitadelUserId)!.status = 'inactive';
    signOuts.failNext = new Error('Command timed out');
    await expect(service.update(colleague.dto.id, { status: 'active' })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(z.statusCalls).toEqual([]);

    await service.update(colleague.dto.id, { status: 'active' });
    expect(signOuts.signedOut).toEqual([colleague.zitadelUserId]);
    expect(z.statusCalls).toEqual(['reactivate:z-colleague']);
  });

  it('signs nobody out for a role change alone', async () => {
    await service.update(colleague.dto.id, { role: 'customer_admin' });
    expect(signOuts.signedOut).toEqual([]);
  });

  it('still disables the colleague when their sessions cannot be ended', async () => {
    signOuts.failNext = new Error('Command timed out');
    await service.update(colleague.dto.id, { status: 'disabled' });
    expect(z.statusCalls).toEqual(['deactivate:z-colleague']);
    expect(session.finishUpdate).toHaveBeenCalledWith(colleague, 'customer_user', 'inactive', [
      {
        action: 'portal.company_user.status_changed',
        meta: { zitadelUserId: colleague.zitadelUserId, status: 'inactive' },
      },
    ]);
  });

  it('enables a disabled colleague who never enrolled as invited, so their invitation can still be cancelled', async () => {
    const disabled = { ...colleague, status: 'inactive' as const };
    records = [admin, disabled];
    z.users.get(colleague.zitadelUserId)!.status = 'inactive';
    z.enrolled.delete(colleague.zitadelUserId);

    await service.update(colleague.dto.id, { status: 'active' });

    expect(z.statusCalls).toEqual(['reactivate:z-colleague']);
    expect(session.finishUpdate).toHaveBeenCalledWith(
      disabled,
      colleague.dto.role,
      'invited',
      expect.any(Array),
    );
  });

  it('keeps a never-enrolled colleague invited on a retry after ZITADEL was already reactivated', async () => {
    const disabled = { ...colleague, status: 'inactive' as const };
    records = [admin, disabled];
    z.enrolled.delete(colleague.zitadelUserId);

    await service.update(colleague.dto.id, { status: 'active' });

    expect(z.statusCalls).toEqual([]);
    expect(session.finishUpdate).toHaveBeenCalledWith(
      disabled,
      colleague.dto.role,
      'invited',
      expect.any(Array),
    );
  });

  it('mirrors the role when a subsequent reactivation fails', async () => {
    z.users.get(colleague.zitadelUserId)!.status = 'inactive';
    records = [
      admin,
      { ...colleague, status: 'inactive', dto: { ...colleague.dto, status: 'disabled' } },
    ];
    const error = new Error('reactivate failed');
    vi.spyOn(z, 'reactivateUser').mockRejectedValueOnce(error);

    await expect(
      service.update(colleague.dto.id, { role: 'customer_admin', status: 'active' }),
    ).rejects.toBe(error);
    expect(z.grants.get(colleague.zitadelUserId)).toEqual(['customer_admin']);
    expect(z.users.get(colleague.zitadelUserId)?.status).toBe('inactive');
    expect((await service.list()).find((u) => u.id === colleague.dto.id)).toMatchObject({
      role: 'customer_admin',
      status: 'disabled',
    });
    expect(session.finishUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ zitadelUserId: colleague.zitadelUserId }),
      'customer_admin',
      'inactive',
      [
        {
          action: 'portal_access.role_granted',
          meta: { zitadelUserId: colleague.zitadelUserId, roles: ['customer_admin'] },
        },
      ],
    );
  });

  it('disables before changing role and mirrors the disable when the role call fails', async () => {
    const error = new Error('role change failed');
    vi.spyOn(z, 'setGrants').mockImplementationOnce(() => {
      expect(z.users.get(colleague.zitadelUserId)?.status).toBe('inactive');
      return Promise.reject(error);
    });
    await expect(
      service.update(colleague.dto.id, { role: 'customer_admin', status: 'disabled' }),
    ).rejects.toBe(error);
    expect(z.grants.get(colleague.zitadelUserId)).toEqual(['customer_user']);
    expect((await service.list()).find((u) => u.id === colleague.dto.id)).toMatchObject({
      role: 'customer_user',
      status: 'disabled',
    });
    expect(session.finishUpdate).toHaveBeenCalledWith(colleague, 'customer_user', 'inactive', [
      {
        action: 'portal.company_user.status_changed',
        meta: { zitadelUserId: colleague.zitadelUserId, status: 'inactive' },
      },
    ]);
  });

  it('surfaces the mapped provider failure when mirroring a completed disable also fails', async () => {
    vi.spyOn(z, 'setGrants').mockRejectedValueOnce(new ZitadelNotConfiguredError());
    session.finishUpdate.mockRejectedValueOnce(new Error('mirror write failed'));

    await expect(
      service.update(colleague.dto.id, { role: 'customer_admin', status: 'disabled' }),
    ).rejects.toMatchObject({ status: 503, response: { code: 'idp_not_configured' } });
    expect(z.statusCalls).toEqual(['deactivate:z-colleague']);
    expect(session.finishUpdate).toHaveBeenCalledOnce();
  });

  it('refuses self-disable and self-demotion', async () => {
    await expect(service.update(admin.dto.id, { status: 'disabled' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(service.update(admin.dto.id, { role: 'customer_user' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(z.setGrantsCalls).toEqual([]);
    expect(z.statusCalls).toEqual([]);
  });

  it('protects last active admin even if the requesting admin principal is stale', async () => {
    p = { ...p, userId: 'other-admin', zitadelUserId: 'z-other-admin' };
    await expect(service.update(admin.dto.id, { status: 'disabled' })).rejects.toMatchObject({
      message: 'The company must keep an active customer admin',
    });
    expect(z.statusCalls).toEqual([]);
  });

  describe('an invited user ZITADEL already reports as active', () => {
    // ZITADEL v4.20.8 projects a user made by v2 CreateUser as USER_STATE_ACTIVE from the start; nothing marks an
    // open invite in its state. Only the local row knows the person has not signed in yet.
    const invitee = {
      dto: {
        ...colleague.dto,
        id: 'invitee',
        email: 'invitee@acme.test',
        status: 'invited',
      },
      zitadelUserId: 'z-invitee',
      status: 'invited',
    } satisfies CompanyUser;

    beforeEach(() => {
      records = [admin, colleague, invitee];
      z.users.set(invitee.zitadelUserId, {
        id: invitee.zitadelUserId,
        orgId: org.zitadelOrgId,
        email: invitee.dto.email,
        status: 'active',
        displayName: invitee.dto.displayName,
        createdAt: null,
      });
      z.grants.set(invitee.zitadelUserId, ['customer_user']);
    });

    it('keeps them invited when their role changes', async () => {
      const result = await service.update(invitee.dto.id, { role: 'customer_admin' });

      expect(z.grants.get(invitee.zitadelUserId)).toEqual(['customer_admin']);
      expect(session.finishUpdate).toHaveBeenCalledWith(
        invitee,
        'customer_admin',
        'invited',
        expect.any(Array),
      );
      expect(result).toMatchObject({ role: 'customer_admin', status: 'invited' });
    });

    it.each(['active', 'disabled'] as const)(
      'refuses status %s until they accept the invite, and calls ZITADEL for nothing',
      async (status) => {
        await expect(service.update(invitee.dto.id, { status })).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect(z.statusCalls).toEqual([]);
        expect(z.setGrantsCalls).toEqual([]);
        expect(session.finishUpdate).not.toHaveBeenCalled();
      },
    );

    it('refuses reactivating one deactivated in ZITADEL before they accepted', async () => {
      z.users.get(invitee.zitadelUserId)!.status = 'inactive';

      await expect(service.update(invitee.dto.id, { status: 'active' })).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(z.statusCalls).toEqual([]);
      expect(session.finishUpdate).not.toHaveBeenCalled();
    });
  });

  it('keeps an active user active when only their role changes', async () => {
    const result = await service.update(colleague.dto.id, { role: 'customer_admin' });

    expect(z.statusCalls).toEqual([]);
    expect(session.finishUpdate).toHaveBeenCalledWith(
      colleague,
      'customer_admin',
      'active',
      expect.any(Array),
    );
    expect(result).toMatchObject({ role: 'customer_admin', status: 'active' });
  });
});
