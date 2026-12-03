import type { RoleKey } from '@bos/contracts';

import { FakeZitadel } from '../../../platform/users/users.fakes';
import {
  portalLoginPolicy,
  type CreateHumanInput,
  type OrgLoginPolicyPatch,
} from '../../../platform/users/zitadel-admin.client';

export const FAKE_PORTAL_URL = 'https://portal.example.test';

/** The shared fake plus the K8 provisioning calls. */
export class FakePortalZitadel extends FakeZitadel {
  calls: string[] = [];
  orgs = new Map<string, string>();
  projectGrants: Array<{ orgId: string; roles: readonly RoleKey[] }> = [];
  policies: Array<{ orgId: string; patch: Readonly<OrgLoginPolicyPatch> }> = [];
  invites: string[] = [];
  private created = 0;

  findOrganizationByName(name: string) {
    this.calls.push('findOrganizationByName');
    return Promise.resolve(this.orgs.get(name) ?? null);
  }

  createOrganization(name: string) {
    this.calls.push('createOrganization');
    const id = `z-org-${this.orgs.size + 1}`;
    this.orgs.set(name, id);
    return Promise.resolve(id);
  }

  portalLoginPolicy(): Readonly<OrgLoginPolicyPatch> {
    return portalLoginPolicy(FAKE_PORTAL_URL);
  }

  ensureOrgLoginPolicy(orgId: string, patch: Readonly<OrgLoginPolicyPatch>) {
    this.calls.push('ensureOrgLoginPolicy');
    this.policies.push({ orgId, patch });
    return Promise.resolve('created' as const);
  }

  ensureProjectGrant(orgId: string, roles: readonly RoleKey[]) {
    this.calls.push('ensureProjectGrant');
    this.projectGrants.push({ orgId, roles });
    return Promise.resolve();
  }

  findHumanByUsername(orgId: string, username: string) {
    this.calls.push('findHumanByUsername');
    return Promise.resolve(
      [...this.users.values()].find((u) => u.orgId === orgId && u.email === username) ?? null,
    );
  }

  override createHuman(orgId?: string, input?: CreateHumanInput) {
    if (!orgId || !input) throw new Error('Expected a human in an organization');
    this.calls.push('createHuman');
    // A counter, not the map size: a deleted user must not hand its id to the next one.
    this.created += 1;
    const id = `z-user-${this.created}`;
    this.users.set(id, {
      id,
      orgId,
      email: input.email,
      displayName: `${input.givenName} ${input.familyName}`,
      // Like ZITADEL v4.20.8: a user made by v2 CreateUser is USER_STATE_ACTIVE before they accept the invite.
      status: 'active',
      createdAt: null,
    });
    return Promise.resolve(id);
  }

  override setGrants(userId: string, orgId: string, roles: RoleKey[]) {
    this.calls.push('setGrants');
    return super.setGrants(userId, orgId, roles);
  }

  /** Ids DeleteUser was called with; an unknown id resolves, as the client turns ZITADEL's 404 into "already gone". */
  deleted: string[] = [];
  deleteUser(userId: string) {
    this.calls.push('deleteUser');
    this.deleted.push(userId);
    this.users.delete(userId);
    return Promise.resolve();
  }

  override sendInviteCode(userId?: string) {
    this.calls.push('sendInviteCode');
    if (userId) this.invites.push(userId);
    return Promise.resolve();
  }
}
