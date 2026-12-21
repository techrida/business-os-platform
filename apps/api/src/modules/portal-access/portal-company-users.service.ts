// PATCH applies a disable before any role change, and reactivates only after the requested role
// change succeeds. If a later provider step fails, mirror and audit the completed steps before
// rethrowing; rolling them back would require another fallible provider mutation.
import {
  type CustomerPortalRoleKey,
  type InvitePortalCompanyUserBody,
  type PortalCompanyUser,
  type UpdatePortalCompanyUserBodySchema,
} from '@bos/contracts';
import { ConflictException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import type { z } from 'zod';

import { can } from '../../platform/authz/can';
import { deleteOpenInvite, inviteAccepted } from '../../platform/users/open-invite';
import { SignOutMarks, signOutBeforeReopen } from '../../platform/users/sign-out-marks';
import { ZitadelAdminClient } from '../../platform/users/zitadel-admin.client';
import { assertCustomerCaller } from '../portal/portal.caller';
import { PortalAccessCaller, type PortalAccessCallerInfo } from './portal-access.caller';
import { mapIdpErrors, provisionPortalAdmin } from './portal-access.service';
import type { PortalAccessStep } from './portal-access.types';
import {
  type CompanyUser,
  type CompanyUsersSession,
  PortalCompanyUsersStore,
  companyUserNotFound,
} from './portal-company-users.store';

type UpdateBody = z.infer<typeof UpdatePortalCompanyUserBodySchema>;

@Injectable()
export class PortalCompanyUsersService {
  private readonly logger = new Logger(PortalCompanyUsersService.name);

  constructor(
    private readonly store: PortalCompanyUsersStore,
    private readonly zitadel: ZitadelAdminClient,
    private readonly caller: PortalAccessCaller,
    private readonly signOuts: SignOutMarks,
  ) {}

  /**
   * Ends a disabled colleague's portal sessions, so an open browser lands on sign-in. Best effort: ZITADEL has already
   * deactivated them, so a failure is logged and the change still goes through.
   */
  private async signOutEverywhere(zitadelUserId: string): Promise<void> {
    try {
      await this.signOuts.signOutEverywhere(zitadelUserId);
    } catch {
      this.logger.warn('Ending the sessions of a disabled company user failed');
    }
  }

  private current(): PortalAccessCallerInfo {
    const caller = this.caller.current();
    assertCustomerCaller(caller.principal);
    const decision = can(caller.principal, 'portal.users.manage');
    if (!decision.allowed) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: decision.reason,
      });
    }
    return caller;
  }

  async list(): Promise<PortalCompanyUser[]> {
    const company = await this.store.company(this.current());
    return (await company.list()).map((user) => user.dto);
  }

  async invite(
    body: InvitePortalCompanyUserBody,
    key: string,
  ): Promise<{ status: number; response: PortalCompanyUser }> {
    const caller = this.current();
    return mapIdpErrors(() =>
      this.store.mutate(caller, async (company) => {
        const users = await company.list();
        await this.assertStillAdmin(caller, company, users);
        const identity = { partyId: caller.principal.partyId, ...body };
        const replay = await company.replay(key, identity);
        if (replay) return replay;
        const email = body.email.toLowerCase();
        const fullName = `${body.givenName} ${body.familyName}`;
        await company.requested('portal.company_user.invite_requested', { email, role: body.role });
        const provisioned = await provisionPortalAdmin(
          this.zitadel,
          {
            // The org is already linked; the shared helper never creates or links an org on this path.
            idpOrgByZitadelId: () => Promise.reject(new Error('Company org must already exist')),
            linkOrg: () => Promise.reject(new Error('Company org must already exist')),
            isMirrored: (id) => company.isMirrored(id),
          },
          {
            scope: caller.scope,
            actor: caller.actor,
            kind: 'customer',
            partyId: caller.principal.partyId!,
            idpOrg: company.org,
            legalName: '',
            fullName,
            email,
            names: { givenName: body.givenName, familyName: body.familyName },
            roles: [body.role],
            beforeRoleGrant: async (user) => {
              if (!user.status)
                throw new ConflictException('The identity provider user status is unknown');
              // Inviting an existing colleague is not an alternative to PATCH (self/last-admin protection).
              if (await company.isMirrored(user.id)) {
                const existing = users.find((u) => u.zitadelUserId === user.id);
                if (!existing || existing.dto.role !== body.role) {
                  throw new ConflictException('Use the existing company user to change their role');
                }
              }
              const roles = await this.zitadel.listGrants(user.id, company.org.zitadelOrgId);
              if (roles.includes('customer_admin') && body.role !== 'customer_admin') {
                throw new ConflictException('Use the existing company user to change their role');
              }
            },
          },
        );
        return company.finishInvite(key, identity, {
          zitadelUserId: provisioned.zitadelUserId,
          displayName: fullName,
          email,
          role: body.role,
          status: provisioned.status,
          steps: provisioned.steps,
        });
      }),
    );
  }

  async update(id: string, body: UpdateBody): Promise<PortalCompanyUser> {
    const caller = this.current();
    return mapIdpErrors(() =>
      this.store.mutate(caller, async (company) => {
        const users = await company.list();
        const user = users.find((u) => u.dto.id === id);
        if (!user) throw companyUserNotFound();
        const removesAdmin = body.role === 'customer_user' || body.status === 'disabled';
        if (id === caller.principal.userId && removesAdmin) {
          throw new ConflictException('You cannot disable or demote yourself');
        }
        if (
          removesAdmin &&
          user.dto.role === 'customer_admin' &&
          user.status === 'active' &&
          !users.some(
            (u) => u.dto.id !== id && u.dto.role === 'customer_admin' && u.status === 'active',
          )
        ) {
          throw new ConflictException('The company must keep an active customer admin');
        }
        // Recheck the actor under the tenant identity lease. The previous request may have demoted/disabled them.
        await this.assertStillAdmin(caller, company, users);
        const remote = await this.zitadel.getUser(user.zitadelUserId);
        if (!remote || remote.orgId !== company.org.zitadelOrgId) throw companyUserNotFound();
        if (!remote.status)
          throw new ConflictException('The identity provider user status is unknown');
        const remoteRoles = await this.zitadel.listGrants(
          user.zitadelUserId,
          company.org.zitadelOrgId,
        );
        const role: CustomerPortalRoleKey =
          body.role ??
          (remoteRoles.includes('customer_admin') ? 'customer_admin' : 'customer_user');
        if (
          !body.role &&
          !remoteRoles.some((r) => r === 'customer_admin' || r === 'customer_user')
        ) {
          throw new ConflictException('The identity provider user role is unknown');
        }
        // ZITADEL reports an invited user as active before they accept (v2 CreateUser makes them
        // USER_STATE_ACTIVE). This update never opens an invited row; the first sign-in does (UserMirror.resolve).
        const current =
          user.status === 'invited' && remote.status === 'active' ? 'invited' : remote.status;
        const status = body.status === 'disabled' ? 'inactive' : (body.status ?? current);
        if (
          body.status &&
          status !== current &&
          (remote.locked || current === 'invited' || user.status === 'invited')
        ) {
          throw new ConflictException(
            'The identity provider cannot change this user’s status until their lock or invitation is resolved',
          );
        }
        // A colleague disabled before they accepted has no sign-in method: enabled, they are an open invite again, so the
        // row goes back to invited (and their invitation can still be cancelled). Read before ZITADEL changes.
        // Decided from the row, not ZITADEL: a retry after ZITADEL was already reactivated still reopens the invite.
        const reopensInvite =
          body.status === 'active' &&
          user.status === 'inactive' &&
          !(await this.zitadel.hasSignInMethod(user.zitadelUserId));
        await company.requested('portal.company_user.update_requested', { userId: id, ...body });
        const steps: PortalAccessStep[] = [];
        let appliedRole: CustomerPortalRoleKey = remoteRoles.includes('customer_admin')
          ? 'customer_admin'
          : remoteRoles.includes('customer_user')
            ? 'customer_user'
            : user.dto.role;
        let appliedStatus = current;
        const applyStatus = async () => {
          if (status === 'active') await signOutBeforeReopen(this.signOuts, user.zitadelUserId);
          if (status !== remote.status) {
            if (status === 'inactive') await this.zitadel.deactivateUser(user.zitadelUserId);
            else await this.zitadel.reactivateUser(user.zitadelUserId);
          }
          if (status === 'inactive') await this.signOutEverywhere(user.zitadelUserId);
          appliedStatus = reopensInvite ? 'invited' : status;
          steps.push({
            action: 'portal.company_user.status_changed',
            meta: { zitadelUserId: user.zitadelUserId, status },
          });
        };
        try {
          if (body.status === 'disabled') await applyStatus();
          if (body.role) {
            await this.zitadel.setGrants(user.zitadelUserId, company.org.zitadelOrgId, [role]);
            appliedRole = role;
            steps.push({
              action: 'portal_access.role_granted',
              meta: { zitadelUserId: user.zitadelUserId, roles: [role] },
            });
          }
          if (body.status === 'active') await applyStatus();
        } catch (error) {
          if (steps.length > 0) {
            try {
              await company.finishUpdate(user, appliedRole, appliedStatus, steps);
            } catch {
              this.logger.warn(
                'Failed to mirror completed company user changes after a provider failure',
              );
            }
          }
          throw error;
        }
        return company.finishUpdate(user, role, appliedStatus, steps);
      }),
    );
  }

  /**
   * Cancels a colleague's invitation nobody accepted, under the tenant identity lease: the row must be an invited user of
   * the caller's company, ZITADEL deletes the user (unless they already have a sign-in method), then the row goes. A retry
   * after a partial failure finishes the job (see deleteOpenInvite and finishCancelInvite).
   */
  async cancelInvite(id: string): Promise<void> {
    const caller = this.current();
    await mapIdpErrors(() =>
      this.store.mutate(caller, async (company) => {
        const users = await company.list();
        // Recheck the actor under the tenant identity lease, as update does.
        await this.assertStillAdmin(caller, company, users);
        const user = users.find((u) => u.dto.id === id);
        if (!user) throw companyUserNotFound();
        // An active colleague who never enrolled (disabled, then enabled before accepting) is an open invite too, if
        // they never made a request and are not flagged: deleteOpenInvite then decides by the sign-in methods.
        if (user.status !== 'invited' && user.status !== 'active') throw inviteAccepted();
        if (user.status === 'active' && !(await company.isOpenInviteCandidate(user.dto.id))) {
          throw inviteAccepted();
        }
        await deleteOpenInvite(
          this.zitadel,
          user.zitadelUserId,
          company.org.zitadelOrgId,
          user.status,
        );
        await company.finishCancelInvite(user);
      }),
    );
  }

  private async assertStillAdmin(
    caller: PortalAccessCallerInfo,
    company: CompanyUsersSession,
    users: CompanyUser[],
  ): Promise<void> {
    const actor = users.find((u) => u.dto.id === caller.principal.userId);
    if (actor?.dto.role === 'customer_admin' && actor.status === 'active') {
      const remote = await this.zitadel.getUser(actor.zitadelUserId);
      if (
        remote?.orgId === company.org.zitadelOrgId &&
        remote.status === 'active' &&
        (await this.zitadel.listGrants(actor.zitadelUserId, company.org.zitadelOrgId)).includes(
          'customer_admin',
        )
      )
        return;
    }
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: 'no_permission',
    });
  }
}
