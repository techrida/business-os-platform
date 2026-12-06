import { z } from 'zod';

/**
 * What the caller may do with their own picture. `editable`: change or remove it at will. `add_once`: the
 * organisation does not let people change their picture, but this person has none yet, so they may add one; after
 * that it is fixed. `fixed`: no change and no removal.
 */
export const OwnPictureRuleSchema = z.enum(['editable', 'add_once', 'fixed']);
export type OwnPictureRule = z.infer<typeof OwnPictureRuleSchema>;

/** Response body of `GET /v1/me/profile`: the caller's own profile as the profile dialog shows it. */
export const MyProfileSchema = z.object({
  /** The caller's `app.users.id`, the owner id of their picture. */
  id: z.guid(),
  givenName: z.string(),
  familyName: z.string(),
  /** The name the product shows; null when the identity provider has none. */
  displayName: z.string().nullable(),
  avatarDocumentId: z.guid().nullable(),
  /** Role keys, for display only: nobody changes their own role here. */
  roles: z.array(z.string()),
  canEditName: z.boolean(),
  picture: OwnPictureRuleSchema,
});
export type MyProfile = z.infer<typeof MyProfileSchema>;

const PersonNamePart = z.string().trim().min(1).max(200);

/** ZITADEL v4.20.8 caps a display name at 200 characters (user.proto SetHumanProfile.display_name). */
const DISPLAY_NAME_MAX = 200;

/** Body of `PUT /v1/me/profile/name`. The display name becomes `${givenName} ${familyName}`, as invitations set it. */
export const UpdateMyNameSchema = z
  .object({
    givenName: PersonNamePart,
    familyName: PersonNamePart,
  })
  .refine((n) => n.givenName.length + 1 + n.familyName.length <= DISPLAY_NAME_MAX, {
    message: `first and last name together may be at most ${DISPLAY_NAME_MAX - 1} characters`,
    path: ['familyName'],
  });
export type UpdateMyName = z.infer<typeof UpdateMyNameSchema>;

/** A named WebAuthn credential: a passkey or a security key. ZITADEL v4.20.8 cannot rename one. */
export const NamedCredentialSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  /** False when the API would refuse to remove it (last second step under forced MFA, or last way to sign in). */
  removable: z.boolean(),
});
export type NamedCredential = z.infer<typeof NamedCredentialSchema>;

/**
 * Response body of `GET /v1/me/security`: the caller's sign-in methods and what their organisation's login policy
 * allows. ZITADEL keeps one authenticator app per person, and any number of passkeys and security keys.
 */
export const MySecuritySchema = z.object({
  hasPassword: z.boolean(),
  authenticatorApp: z.boolean(),
  /** False when removing the app would leave no second step the policy accepts while one is required. */
  authenticatorAppRemovable: z.boolean(),
  passkeys: z.array(NamedCredentialSchema),
  securityKeys: z.array(NamedCredentialSchema),
  policy: z.object({
    /** The organisation requires a second step at sign-in (`forceMfa`, or `forceMfaLocalOnly` for password sign-ins). */
    forceMfa: z.boolean(),
    authenticatorAppAllowed: z.boolean(),
    securityKeysAllowed: z.boolean(),
    passkeysAllowed: z.boolean(),
  }),
});
export type MySecurity = z.infer<typeof MySecuritySchema>;

/** The two kinds of key the sign-in host's own pages register. */
export const AddKeyKindSchema = z.enum(['passkey', 'security_key']);
export type AddKeyKind = z.infer<typeof AddKeyKindSchema>;

/**
 * Response of `POST /v1/me/security/add-key/:kind` (needs a recent sign-in): the page on the sign-in host where the
 * browser registers the key. A key is bound to the host it was made on, and the sign-in pages only offer keys made
 * there, so the workspace cannot run the ceremony itself.
 */
export const AddKeyLinkSchema = z.object({ url: z.url({ protocol: /^https$/ }) });
export type AddKeyLink = z.infer<typeof AddKeyLinkSchema>;

/**
 * Body of `POST /v1/me/security/sign-in-check` (X-C06). `notBefore` is epoch seconds: the sign-in counts only when
 * the ZITADEL session's first factor (password, passkey with user verification, external identity provider) was
 * checked at or after it. The BFF sends the ID token of the sign-in in x-bos-id-token.
 */
export const SignInCheckRequestSchema = z.object({
  notBefore: z.number().int().positive(),
});
export type SignInCheckRequest = z.infer<typeof SignInCheckRequestSchema>;

/**
 * Why the answer is `rejected` or `unknown`. Logged by the BFF; never shown to a person. `identity_server` (ZITADEL
 * unreachable or 5xx) is the only `unknown` reason; every other reason comes with `rejected` (R-20).
 */
export const SignInCheckReasonSchema = z.enum([
  'no_id_token',
  'id_token_invalid',
  'no_session_id',
  'session_user_mismatch',
  'identity_server',
  'identity_server_refused',
  'no_first_factor',
]);
export type SignInCheckReason = z.infer<typeof SignInCheckReasonSchema>;

/**
 * Response of `POST /v1/me/security/sign-in-check`. `fresh`: the first factor is recent enough. `stale`: it is not,
 * and the API has ended that ZITADEL session. `rejected`: the check failed closed (bad or missing token, another
 * user's session, no readable first factor, ZITADEL refused); the BFF aborts the login and no session is ended.
 * `unknown`: ZITADEL was unreachable or answered 5xx; the BFF lets the sign-in go ahead.
 */
export const SignInCheckSchema = z.object({
  result: z.enum(['fresh', 'stale', 'rejected', 'unknown']),
  reason: SignInCheckReasonSchema.optional(),
});
export type SignInCheck = z.infer<typeof SignInCheckSchema>;

/** Body of `POST /v1/me/security/password`. ZITADEL checks the current password and the complexity policy. */
export const ChangeMyPasswordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(1).max(200),
});
export type ChangeMyPassword = z.infer<typeof ChangeMyPasswordSchema>;

/**
 * Body of `POST /v1/me/security/authenticator-app`. ZITADEL refuses a second app while one is active, so `replace`
 * removes the current one first and registers a new one in the same call. Until the new code is verified the person
 * has no app; if they stop there, the forced second step makes them set one up at their next sign-in.
 */
export const StartAuthenticatorAppSchema = z.object({
  replace: z.boolean().default(false),
});
export type StartAuthenticatorApp = z.infer<typeof StartAuthenticatorAppSchema>;

/**
 * Response of `POST /v1/me/security/authenticator-app` (start or replace): the secret to scan. Never logged and
 * never stored by the product; ZITADEL holds it until the code is verified.
 */
export const AuthenticatorAppSetupSchema = z.object({
  uri: z.string().min(1),
  secret: z.string().min(1),
});
export type AuthenticatorAppSetup = z.infer<typeof AuthenticatorAppSetupSchema>;

/** Body of `POST /v1/me/security/authenticator-app/verify`. */
export const VerifyAuthenticatorAppSchema = z.object({
  code: z.string().regex(/^\d{6}$/, 'enter the 6-digit code'),
});
export type VerifyAuthenticatorApp = z.infer<typeof VerifyAuthenticatorAppSchema>;

/** Error codes the profile and security routes answer with, beside the shared ones. */
export const MY_PROFILE_ERROR_CODES = {
  /** The organisation does not let people change their name or picture. 403. */
  profileLocked: 'profile_locked',
  /** The current password is wrong. 400. */
  currentPasswordWrong: 'current_password_wrong',
  /** The new password does not meet the password policy. 400. */
  passwordPolicy: 'password_policy',
  /** Removing this would leave no second step while the organisation requires one. 409. */
  lastSecondFactor: 'last_second_factor',
  /** Removing this would leave no way to sign in. 409. */
  lastSignInMethod: 'last_sign_in_method',
  /** The organisation's login policy does not allow this kind of sign-in method. 403. */
  methodNotAllowed: 'method_not_allowed',
  /** Another change to this person's sign-in methods is still running. 409. */
  changeInProgress: 'change_in_progress',
  /** A password change by a person who has no password yet; they set one through the emailed link. 409. */
  noPassword: 'no_password',
} as const;
