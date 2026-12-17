// The caller's own sign-in methods (PROD-U34): GET /v1/me/security, the password change and link, the authenticator
// app, and removing a security key or a passkey, for staff and portal users alike (PROD-U45). The ZITADEL user id is
// always the caller's own (ctx().userId, the verified token's `sub`), and the login policy the guards read is the
// caller's own org's. Step-up for the app and the removals is checked in the controller.
//
// ZITADEL never refuses removing the last second factor and never checks the org's allowed factor types, so the
// guards here do. ZITADEL is called with no transaction open; removals for one person run one at a time under their
// lease, and the guards apply this API's own recent changes on top of ZITADEL's lagging lists
// (sign-in-method-changes.ts). ZITADEL's errors are mapped by their stable ids (COMMAND-3M0fs, ...), never by their
// wording; anything unmapped is a plain 503. A password, code or authenticator secret is never logged, audited or put
// in an error.
import { randomUUID } from 'node:crypto';

import {
  type AddKeyLink,
  AddKeyKindSchema,
  AddKeyLinkSchema,
  type AuthenticatorAppSetup,
  ChangeMyPasswordSchema,
  type MySecurity,
  MY_PROFILE_ERROR_CODES,
  type SignInCheck,
  StartAuthenticatorAppSchema,
  VerifyAuthenticatorAppSchema,
} from '@bos/contracts';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { z } from 'zod';

import { AuditService } from '../../platform/audit/audit.service';
import { AppConfig } from '../../platform/config/config';
import { type Principal, principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { requestTx, withTx } from '../../platform/db/tx';
import { ctx } from '../../platform/tenancy/request-context';
import { UsersStore } from '../../platform/users/users.store';
import {
  LOGIN_V2_BASE_PATH,
  type SessionFactors,
  type SignInPolicy,
  ZitadelAdminClient,
  ZitadelHttpError,
  ZitadelNotConfiguredError,
} from '../../platform/users/zitadel-admin.client';
import { judgeSignIn, zitadelFailureCheck } from './sign-in-check';
import {
  busy,
  type NewRemoval,
  SignInMethodChanges,
  type SignInMethods,
  withRecentChanges,
} from './sign-in-method-changes';
import {
  appRemovalRefusal,
  passkeyRemovalRefusal,
  type RemovalRefusal,
  securityKeyRemovalRefusal,
} from './sign-in-guards';

/** ZITADEL v4.20.8 error ids (internal/command, internal/domain). */
const WRONG_PASSWORD = 'COMMAND-3M0fs';
/** The person has no password yet, so there is no current one to check. */
const NO_PASSWORD = 'COMMAND-3nJ4t';
const LOCKED = ['COMMAND-JLK35', 'COMMAND-SFA3t'];
const PASSWORD_RULES: Readonly<Record<string, string>> = {
  'DOMAIN-HuJf6': 'The new password is too short.',
  'DOMAIN-co3Xw': 'The new password needs a lower-case letter.',
  'DOMAIN-VoaRj': 'The new password needs a capital letter.',
  'DOMAIN-ZBv4H': 'The new password needs a number.',
  'DOMAIN-ZDLwA': 'The new password needs a symbol.',
  'COMMAND-Aesh5': 'The new password must be different from the current one.',
};

/**
 * The person's methods two ways: `shown`, what they still have as far as anyone knows (a removal whose outcome is
 * unknown is not applied), and `guarded`, what the guards may rely on (it is).
 */
interface MethodViews {
  shown: SignInMethods;
  guarded: SignInMethods;
}

/** True when the call never reached ZITADEL, so it changed nothing there. */
function nothingReachedZitadel(error: unknown): boolean {
  if (error instanceof ZitadelNotConfiguredError) return true;
  const code = (e: unknown) =>
    typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined;
  const cause =
    typeof error === 'object' && error !== null && 'cause' in error ? error.cause : undefined;
  return [code(error), code(cause)].some((c) => c === 'ECONNREFUSED' || c === 'ENOTFOUND');
}

interface Caller {
  p: Principal;
  sub: string;
}

const unavailable = () =>
  new ServiceUnavailableException({
    code: 'unavailable',
    message: 'Your sign-in methods could not be changed just now. Try again in a moment.',
  });

const zitadelId = (error: unknown): string =>
  error instanceof ZitadelHttpError ? error.message : '';

const errorName = (error: unknown): string => (error instanceof Error ? error.name : 'unknown');

function parseOr400<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new BadRequestException({
      code: 'bad_request',
      message: parsed.error.issues[0]?.message ?? 'Bad request',
    });
  }
  return parsed.data;
}

@Injectable()
export class MySecurityService {
  private readonly logger = new Logger(MySecurityService.name);
  private readonly changes: SignInMethodChanges;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly zitadel: ZitadelAdminClient,
    private readonly audit: AuditService,
    private readonly store: UsersStore,
    private readonly config: AppConfig,
  ) {
    this.changes = new SignInMethodChanges(db);
  }

  async get(): Promise<MySecurity> {
    const c = this.caller();
    const [{ shown, guarded }, policy] = await Promise.all([this.methods(c.sub), this.policy(c.p)]);
    return {
      hasPassword: shown.hasPassword,
      authenticatorApp: shown.authenticatorApp,
      authenticatorAppRemovable:
        shown.authenticatorApp && appRemovalRefusal(guarded, policy) === null,
      passkeys: shown.passkeys.map((k) => ({
        ...k,
        removable: passkeyRemovalRefusal(guarded, policy, k.id) === null,
      })),
      securityKeys: shown.securityKeys.map((k) => ({
        ...k,
        removable: securityKeyRemovalRefusal(guarded, policy, k.id) === null,
      })),
      policy: {
        forceMfa: policy.forceMfa,
        authenticatorAppAllowed: policy.authenticatorAppAllowed,
        securityKeysAllowed: policy.securityKeysAllowed,
        passkeysAllowed: policy.passkeysAllowed,
      },
    };
  }

  /** X-C06. Judges the caller's own ZITADEL session `sessionId`; ends it only when stale. Never throws for ZITADEL trouble. */
  async signInCheck(sessionId: string, notBefore: number): Promise<SignInCheck> {
    const { sub } = this.caller();
    let factors: SessionFactors;
    try {
      factors = await this.zitadel.getSessionFactors(sessionId);
    } catch (error) {
      // The name only: a ZitadelHttpError message carries ZITADEL detail.
      this.logger.warn({ event: 'me.sign_in_check_failed', error: errorName(error) });
      return zitadelFailureCheck(error);
    }
    const verdict = judgeSignIn(factors, sub, notBefore);
    if (verdict.reason === 'session_user_mismatch') {
      // Not the caller's session: never end it.
      this.logger.warn({ event: 'me.sign_in_check_mismatch' });
      return verdict;
    }
    if (verdict.result === 'stale') {
      // Ended so the next attempt must ask for the password, not only the one-time code.
      try {
        await this.zitadel.endSession(sessionId);
      } catch (error) {
        this.logger.warn({ event: 'me.sign_in_check_end_failed', error: errorName(error) });
      }
    }
    return verdict;
  }

  /**
   * The page on the sign-in host where the browser registers a new passkey or security key (bos-u34 spike S3). Behind
   * step-up in the controller: the fresh sign-in also refreshes the sign-in host's own session, which that page reads
   * the person from.
   */
  async addKeyLink(rawKind: string): Promise<AddKeyLink> {
    const c = this.caller();
    const parsed = AddKeyKindSchema.safeParse(rawKind);
    if (!parsed.success) {
      throw new BadRequestException({ code: 'bad_request', message: 'Unknown kind of key.' });
    }
    const kind = parsed.data;
    const [policy, loginName, org] = await Promise.all([
      this.policy(c.p),
      this.loginName(c.sub),
      this.zitadelOrgOf(c.p),
    ]);
    const allowed = kind === 'passkey' ? policy.passkeysAllowed : policy.securityKeysAllowed;
    if (!allowed) {
      throw new ForbiddenException({
        code: MY_PROFILE_ERROR_CODES.methodNotAllowed,
        message:
          kind === 'passkey'
            ? 'Your organisation does not allow passkeys.'
            : 'Your organisation does not allow security keys.',
      });
    }
    if (loginName === null) throw unavailable();
    // Built only from the OIDC issuer's origin; checked against the contract so a misconfigured (non-https) issuer
    // answers 503 instead of a link the browser would follow.
    const link = AddKeyLinkSchema.safeParse({
      url: this.addKeyPageUrl(kind === 'passkey' ? 'passkey' : 'u2f', loginName, org),
    });
    if (!link.success) {
      this.logger.error('add-key link refused: the OIDC issuer is not https');
      throw unavailable();
    }
    return link.data;
  }

  /** No step-up: the current password is the proof, and ZITADEL counts wrong ones toward the lockout. */
  async changePassword(body: unknown): Promise<void> {
    const c = this.caller();
    const { currentPassword, newPassword } = parseOr400(ChangeMyPasswordSchema, body);
    try {
      await this.zitadel.changePassword(c.sub, currentPassword, newPassword);
    } catch (error) {
      const detail = zitadelId(error);
      if (detail.includes(WRONG_PASSWORD)) {
        throw new BadRequestException({
          code: MY_PROFILE_ERROR_CODES.currentPasswordWrong,
          message: 'Your current password is not right.',
        });
      }
      if (detail.includes(NO_PASSWORD)) {
        throw new ConflictException({
          code: MY_PROFILE_ERROR_CODES.noPassword,
          message: "You don't have a password yet. Use 'Set a password' to get a link by email.",
        });
      }
      const rule = Object.keys(PASSWORD_RULES).find((id) => detail.includes(id));
      if (rule !== undefined) {
        throw new BadRequestException({
          code: MY_PROFILE_ERROR_CODES.passwordPolicy,
          message: PASSWORD_RULES[rule],
        });
      }
      if (LOCKED.some((id) => detail.includes(id))) {
        // The answer every route gives a locked (inactive) person.
        throw new ForbiddenException({
          code: 'forbidden',
          message: 'Your account is locked after too many wrong tries. Try again later.',
          reason: 'inactive_user',
        });
      }
      throw this.failed('password change', error);
    }
    await this.audited(c, 'users.password_changed', {});
  }

  /** For a person with no password yet: ZITADEL mails them a link to set one. */
  async sendPasswordLink(): Promise<void> {
    const c = this.caller();
    try {
      await this.zitadel.sendPasswordReset(c.sub);
    } catch (error) {
      throw this.failed('password link', error);
    }
    await this.audited(c, 'users.password_link_sent', {});
  }

  /**
   * Starts an authenticator app. ZITADEL keeps one per person, so `replace` removes the current one first, under
   * the lease. While the org requires a second step, that removal follows the same rule as removing the app (409
   * last_second_factor when it is the only second step), so replacing never leaves such a person with a password
   * only; they add another second step first.
   */
  async startAuthenticatorApp(body: unknown): Promise<AuthenticatorAppSetup> {
    const c = this.caller();
    const { replace } = parseOr400(StartAuthenticatorAppSchema, body);
    const policy = await this.policy(c.p);
    if (!policy.authenticatorAppAllowed) throw methodNotAllowed();
    if (replace) {
      await this.removeWith(c, {
        change: { kind: 'app_removed' },
        check: ({ shown, guarded }) => {
          if (!shown.authenticatorApp) return false;
          refuse(appRemovalRefusal(guarded, policy));
          return true;
        },
        call: () => this.zitadel.removeTotp(c.sub),
        meta: { method: 'authenticator_app', replaced: true },
      });
    } else if ((await this.methods(c.sub)).shown.authenticatorApp) {
      throw appExists();
    }
    try {
      return await this.zitadel.registerTotp(c.sub);
    } catch (error) {
      if (error instanceof ZitadelHttpError && error.status === 409) throw appExists();
      throw this.failed('authenticator app start', error);
    }
  }

  /**
   * Under the person's lease like the removals, so a removal cannot run between ZITADEL taking the code and the app
   * being recorded here: a late answer would otherwise record the app after the removal and bring it back. An unknown
   * outcome (timeout, 5xx) records nothing, so the app counts only once ZITADEL lists it.
   */
  async verifyAuthenticatorApp(body: unknown): Promise<void> {
    const c = this.caller();
    const { code } = parseOr400(VerifyAuthenticatorAppSchema, body);
    await this.underLease(c, async (holder, since) => {
      try {
        await this.zitadel.verifyTotp(c.sub, code);
      } catch (error) {
        if (error instanceof ZitadelHttpError && error.status >= 400 && error.status < 500) {
          throw new BadRequestException({
            code: 'bad_request',
            message: 'That code is not right. Check the app and enter the newest code.',
          });
        }
        throw this.failed('authenticator app verify', error);
      }
      // ZITADEL took the code, so this succeeds even if the lease ran out meanwhile: the app is then recorded only if
      // no newer app change came in (a removal after it must not be undone), else only logged.
      try {
        await this.changes.record(c.sub, holder, { kind: 'app_verified' });
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        const recorded = await this.changes.recordUnlessNewerApp(
          c.sub,
          { kind: 'app_verified' },
          since,
        );
        if (!recorded) {
          this.logger.warn(
            'verified authenticator app not recorded: a newer app change came in after the lease ran out',
          );
        }
      }
      await this.audited(c, 'users.mfa_added', { method: 'authenticator_app' });
    });
  }

  async removeAuthenticatorApp(): Promise<void> {
    const c = this.caller();
    const policy = await this.policy(c.p);
    await this.removeWith(c, {
      change: { kind: 'app_removed' },
      check: ({ shown, guarded }) => {
        if (!shown.authenticatorApp) throw notFound();
        refuse(appRemovalRefusal(guarded, policy));
        return true;
      },
      call: () => this.zitadel.removeTotp(c.sub),
      meta: { method: 'authenticator_app' },
    });
  }

  async removeSecurityKey(keyId: string): Promise<void> {
    const c = this.caller();
    const policy = await this.policy(c.p);
    let name = '';
    await this.removeWith(c, {
      change: { kind: 'security_key_removed', id: keyId },
      check: ({ shown, guarded }) => {
        const key = shown.securityKeys.find((k) => k.id === keyId);
        if (key === undefined) throw notFound();
        name = key.name;
        refuse(securityKeyRemovalRefusal(guarded, policy, keyId));
        return true;
      },
      call: () => this.zitadel.removeSecurityKey(c.sub, keyId),
      meta: () => ({ method: 'security_key', name }),
    });
  }

  async removePasskey(passkeyId: string): Promise<void> {
    const c = this.caller();
    const policy = await this.policy(c.p);
    let name = '';
    await this.removeWith(c, {
      change: { kind: 'passkey_removed', id: passkeyId },
      check: ({ shown, guarded }) => {
        const key = shown.passkeys.find((k) => k.id === passkeyId);
        if (key === undefined) throw notFound();
        name = key.name;
        refuse(passkeyRemovalRefusal(guarded, policy, passkeyId));
        return true;
      },
      call: () => this.zitadel.removePasskey(c.sub, passkeyId),
      meta: () => ({ method: 'passkey', name }),
    });
  }

  /**
   * One removal under the person's lease: read the methods (ZITADEL's lists plus recent changes), run `check` (it
   * throws a refusal, or answers false when there is nothing to remove), record the removal as pending, call ZITADEL,
   * settle it, audit.
   *   - Removed, or 404 (already gone, say by an earlier try whose answer was lost): settled, success.
   *   - Refused outright (another 4xx), or nothing reached ZITADEL (connection refused, not configured): forgotten.
   *   - Unknown outcome (timeout, 5xx): left pending. The guards count it as gone (fail closed); the person still sees
   *     the method, and a retry calls ZITADEL again.
   */
  private async removeWith(
    c: Caller,
    step: {
      change: NewRemoval;
      check: (methods: MethodViews) => boolean;
      call: () => Promise<void>;
      meta: Record<string, unknown> | (() => Record<string, unknown>);
    },
  ): Promise<void> {
    await this.underLease(c, async (holder) => {
      if (!step.check(await this.methods(c.sub))) return;
      const change = await this.changes.record(c.sub, holder, { ...step.change, pending: true });
      try {
        await step.call();
      } catch (error) {
        // Only ZITADEL's own not_found says the method is gone; a 404 page from a proxy or a wrong route says nothing.
        const alreadyGone =
          error instanceof ZitadelHttpError && error.status === 404 && error.code === 'not_found';
        if (!alreadyGone) {
          const refused =
            error instanceof ZitadelHttpError && error.status >= 400 && error.status < 500;
          if (refused || nothingReachedZitadel(error)) await this.changes.forget(c.sub, change);
          throw this.failed(change.kind, error);
        }
      }
      await this.changes.settle(c.sub, change);
      await this.audited(
        c,
        'users.mfa_removed',
        typeof step.meta === 'function' ? step.meta() : step.meta,
      );
    });
  }

  /** Runs `fn` holding the person's lease: one change to their sign-in methods at a time. */
  private async underLease(
    c: Caller,
    fn: (holder: string, since: number) => Promise<void>,
  ): Promise<void> {
    const holder = randomUUID();
    const since = await this.changes.claimFrom(c.sub, holder);
    if (since === null) throw busy();
    try {
      await fn(holder, since);
    } finally {
      await this.changes.release(c.sub, holder);
    }
  }

  private caller(): Caller {
    return { p: principal(), sub: ctx().userId };
  }

  private async methods(sub: string): Promise<MethodViews> {
    try {
      const [factors, passkeys, hasPassword, recent] = await Promise.all([
        this.zitadel.listSecondFactors(sub),
        this.zitadel.listPasskeys(sub),
        this.zitadel.hasPassword(sub),
        this.changes.recent(sub),
      ]);
      const listed = { ...factors, passkeys, hasPassword };
      return {
        shown: withRecentChanges(listed, recent, false),
        guarded: withRecentChanges(listed, recent, true),
      };
    } catch (error) {
      throw this.failed('sign-in methods read', error);
    }
  }

  private async policy(p: Principal): Promise<SignInPolicy> {
    const org = await this.zitadelOrgOf(p);
    try {
      return await this.zitadel.signInPolicy(org);
    } catch (error) {
      throw this.failed('login policy read', error);
    }
  }

  private async loginName(sub: string): Promise<string | null> {
    try {
      return await this.zitadel.preferredLoginName(sub);
    } catch (error) {
      throw this.failed('login name read', error);
    }
  }

  /**
   * The Login V2 add page. It is on the auth host, the OIDC issuer's, because a key is bound to the host it was made
   * on; the page reads the person from the auth host's own session, so a stranger gets "session expired".
   */
  private addKeyPageUrl(kind: 'passkey' | 'u2f', loginName: string, zitadelOrgId: string): string {
    const query = new URLSearchParams({ loginName, organization: zitadelOrgId });
    const origin = new URL(this.config.OIDC_ISSUER).origin;
    return `${origin}${LOGIN_V2_BASE_PATH}/${kind}/set?${query.toString()}`;
  }

  private async zitadelOrgOf(p: Principal): Promise<string> {
    const org = await this.store.idpOrgById(p.idpOrgId);
    if (org === null) throw unavailable();
    return org.zitadelOrgId;
  }

  /**
   * Runs after ZITADEL already made the change, so a failed audit write must not turn it into an error the person
   * retries: it is logged as "audit missing" (the action and the app user id, nothing else) and the request succeeds.
   */
  private async audited(c: Caller, action: string, meta: Record<string, unknown>): Promise<void> {
    const { scope, actor } = requestTx();
    try {
      await withTx(this.db, scope, actor, (tx) =>
        this.audit.record(tx, { action, entityType: 'users', entityId: c.p.userId, meta }),
      );
    } catch (error) {
      this.logger.error({
        message: 'audit missing',
        action,
        userId: c.p.userId,
        error: error instanceof Error ? error.name : 'error',
      });
    }
  }

  /** Logs the error's name only (never a body), and answers a plain 503; an HTTP refusal of ours passes through. */
  private failed(what: string, error: unknown): HttpException {
    if (error instanceof HttpException) return error;
    this.logger.warn(`${what} failed: ${error instanceof Error ? error.name : 'error'}`);
    return unavailable();
  }
}

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Not found' });

/** Throws the 409 for a refusal from sign-in-guards.ts. */
function refuse(refusal: RemovalRefusal | null): void {
  if (refusal === 'last_second_factor') {
    throw new ConflictException({
      code: MY_PROFILE_ERROR_CODES.lastSecondFactor,
      message: 'Your organisation requires a second step. Add another before removing this one.',
    });
  }
  if (refusal === 'last_sign_in_method') {
    throw new ConflictException({
      code: MY_PROFILE_ERROR_CODES.lastSignInMethod,
      message: 'This is your only way to sign in. Set a password or add another passkey first.',
    });
  }
}

const methodNotAllowed = () =>
  new ForbiddenException({
    code: MY_PROFILE_ERROR_CODES.methodNotAllowed,
    message: 'Your organisation does not allow an authenticator app.',
  });

const appExists = () =>
  new ConflictException({
    code: 'conflict',
    message: 'You already have an authenticator app. Replace it instead.',
  });
