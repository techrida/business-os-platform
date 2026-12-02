/**
 * The Business OS wording of every notification ZITADEL sends for us. Bootstrap writes these into the instance's
 * custom message texts for every language ZITADEL ships: the product is English only, so a user whose preferred
 * language is, say, German gets this English text rather than ZITADEL's German built-in.
 *
 * Placeholders are Go templates filled by ZITADEL (internal/notification/types at v4.20.8). Only the arguments ZITADEL
 * passes for that message may be used: an unknown one prints "<no value>". `{{.ApplicationName}}` is never used: when
 * the invite request names no application ZITADEL fills in "ZITADEL" (handlers/user_notifier.go).
 *
 * Subjects and titles avoid apostrophes and quotes: they are sent as the mail subject, outside the HTML escaping.
 */

/** The message types bootstrap writes (the URL segment of each admin v1 message-text endpoint). */
export const MESSAGE_TEXT_TYPES = [
  'init',
  'passwordreset',
  'verifyemail',
  'verifyphone',
  'verifyemailotp',
  'domainclaimed',
  'passwordless_registration',
  'password_change',
  'invite_user',
] as const;
export type MessageTextType = (typeof MESSAGE_TEXT_TYPES)[number];

/** Every key ZITADEL's TemplateData.Translate looks up, for emails and SMS alike. */
export const MESSAGE_TEXT_FIELDS = [
  'title',
  'preHeader',
  'subject',
  'greeting',
  'text',
  'buttonText',
  'footerText',
] as const;
export type MessageTextField = (typeof MESSAGE_TEXT_FIELDS)[number];
export type MessageText = Record<MessageTextField, string>;

export const PRODUCT_NAME = 'Business OS';

/** The arguments every message gets (types/user_email.go mapNotifyUserToArgs). */
const USER_ARGS = [
  'UserID',
  'OrgID',
  'UserName',
  'FirstName',
  'LastName',
  'NickName',
  'DisplayName',
  'LastEmail',
  'VerifiedEmail',
  'LastPhone',
  'VerifiedPhone',
  'PreferredLoginName',
  'LoginName',
  'LoginNames',
  'ChangeDate',
  'CreationDate',
] as const;

/** The extra arguments each message type gets, from internal/notification/types/*.go at v4.20.8. */
export const MESSAGE_ARGS: Record<MessageTextType, readonly string[]> = {
  init: [...USER_ARGS, 'Code'],
  passwordreset: [...USER_ARGS, 'Code'],
  verifyemail: [...USER_ARGS, 'Code'],
  verifyphone: [...USER_ARGS, 'Code', 'Domain'],
  verifyemailotp: [...USER_ARGS, 'OTP', 'Origin', 'Domain', 'Expiry'],
  domainclaimed: [...USER_ARGS, 'TempUsername', 'Domain'],
  passwordless_registration: USER_ARGS,
  password_change: USER_ARGS,
  invite_user: [...USER_ARGS, 'Code', 'ApplicationName'],
};

const GREETING = 'Hello {{.DisplayName}},';
const FOOTER = `Sent by ${PRODUCT_NAME}`;

/** The Business OS text of every message. Every field is non-empty: the PUT removes a field it is sent empty. */
export const BOS_MESSAGE_TEXTS: Record<MessageTextType, MessageText> = {
  init: {
    title: 'Set up your Business OS account',
    preHeader: 'Choose a password and sign in for the first time.',
    subject: 'Set up your Business OS account',
    greeting: GREETING,
    text:
      'An account has been created for you in Business OS. Your username is {{.PreferredLoginName}}. ' +
      'Click the button below to choose a password and finish setting it up. ' +
      'If the button does not work, use this code: {{.Code}}. ' +
      'If you were not expecting this email, you can ignore it.',
    buttonText: 'Set up my account',
    footerText: FOOTER,
  },
  passwordreset: {
    title: 'Reset your password',
    preHeader: 'Choose a new password for your Business OS account.',
    subject: 'Reset your Business OS password',
    greeting: GREETING,
    text:
      'We received a request to reset your Business OS password. Click the button below to choose a new one. ' +
      'If the button does not work, use this code: {{.Code}}. ' +
      'If you did not ask for this, you can ignore this email. Your password stays the same.',
    buttonText: 'Reset password',
    footerText: FOOTER,
  },
  verifyemail: {
    title: 'Confirm your email address',
    preHeader: 'One click to confirm this address for Business OS.',
    subject: 'Confirm your email address for Business OS',
    greeting: GREETING,
    text:
      'Please confirm that this email address belongs to your Business OS account. ' +
      'If the button does not work, use this code: {{.Code}}. ' +
      'If you did not add this address, you can ignore this email.',
    buttonText: 'Confirm email address',
    footerText: FOOTER,
  },
  verifyphone: {
    title: 'Confirm your phone number',
    preHeader: 'Your Business OS code to confirm your phone number.',
    subject: 'Confirm your phone number for Business OS',
    greeting: GREETING,
    text: 'Your Business OS code to confirm this phone number is {{.Code}}.',
    buttonText: 'Confirm phone number',
    footerText: FOOTER,
  },
  verifyemailotp: {
    title: 'Your sign-in code',
    preHeader: 'Use this code to finish signing in to Business OS.',
    subject: 'Your Business OS sign-in code',
    greeting: GREETING,
    text:
      'Your sign-in code is {{.OTP}}. It expires in a few minutes, or click the button below instead. ' +
      'If you did not try to sign in, you can ignore this email, but consider changing your password.',
    buttonText: 'Sign in',
    footerText: FOOTER,
  },
  domainclaimed: {
    title: 'Your username has changed',
    preHeader: 'Sign in with your temporary username and update your email.',
    subject: 'Your Business OS username has changed',
    greeting: GREETING,
    text:
      'The domain {{.Domain}} is now managed by an organization that your account does not belong to. ' +
      'Until you change your email address, sign in with the temporary username {{.TempUsername}}. ' +
      'You will be asked for a new email address when you sign in.',
    buttonText: 'Sign in',
    footerText: FOOTER,
  },
  passwordless_registration: {
    title: 'Add a passkey',
    preHeader: 'Sign in to Business OS with your device instead of a password.',
    subject: 'Add a passkey to your Business OS account',
    greeting: GREETING,
    text:
      'We received a request to add a passkey to your Business OS account. ' +
      'Click the button below to set it up on your device. ' +
      'If you did not ask for this, you can ignore this email.',
    buttonText: 'Add passkey',
    footerText: FOOTER,
  },
  password_change: {
    title: 'Your password was changed',
    preHeader: 'The password for your Business OS account was just changed.',
    subject: 'Your Business OS password was changed',
    greeting: GREETING,
    text:
      'The password for your Business OS account was just changed. If you did this, there is nothing else to do. ' +
      'If you did not, reset your password right away and let your administrator know.',
    buttonText: 'Sign in',
    footerText: FOOTER,
  },
  invite_user: {
    title: 'You are invited to Business OS',
    preHeader: 'Accept your invite, choose a password and sign in.',
    subject: 'You are invited to Business OS',
    greeting: GREETING,
    text:
      'You have been invited to join your team on Business OS. ' +
      'Click the button below to accept the invite, choose a password and sign in. ' +
      'If you were not expecting this invite, you can ignore this email.',
    buttonText: 'Accept invite',
    footerText: FOOTER,
  },
};

/**
 * Values earlier Business OS releases wrote (v0.5.2 and before filled empty fields with these). A field still holding
 * one of them was never edited by an admin, so bootstrap replaces it like a ZITADEL built-in.
 */
export const PREVIOUS_BOS_VALUES: Record<MessageTextField, readonly string[]> = {
  title: [PRODUCT_NAME],
  preHeader: [PRODUCT_NAME],
  subject: [PRODUCT_NAME],
  greeting: [GREETING],
  text: [],
  buttonText: [PRODUCT_NAME],
  footerText: [PRODUCT_NAME],
};

/**
 * The text bootstrap stores: each field that is empty, still ZITADEL's built-in for that language, or a value an
 * earlier Business OS release wrote gets the Business OS text; anything else was set in the console and stays.
 */
export function brandedMessageText(
  type: MessageTextType,
  current: MessageText,
  builtIn: MessageText,
): MessageText {
  const ours = BOS_MESSAGE_TEXTS[type];
  const next = { ...current };
  for (const field of MESSAGE_TEXT_FIELDS) {
    const value = current[field];
    const untouched =
      value === '' || value === builtIn[field] || PREVIOUS_BOS_VALUES[field].includes(value);
    if (untouched) next[field] = ours[field];
  }
  return next;
}
