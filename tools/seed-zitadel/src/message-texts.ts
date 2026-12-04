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

import { V053_MESSAGE_TEXTS } from './message-texts-v053.js';
import { V054_MESSAGE_TEXTS } from './message-texts-v054.js';
import { ZITADEL_SEEDED_MESSAGE_TEXTS } from './message-texts-zitadel-seeded.js';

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

/**
 * The last sentence of every emailed text: the button's address as plain text, for a mail client that breaks the
 * button. ZITADEL passes the address to the HTML template but not to the texts (types/notification.go SendEmail), so
 * a plain `{{.URL}}` would print "<no value>". It does render the finished email a second time as a template over
 * the same data (templates/template.go GetParsedTemplate). So the text holds `{{.URL}}` inside quoted string literals:
 * the text's own pass prints them as `{{if .URL}}...{{.URL}}{{end}}`, and the second pass fills in the button's
 * address, HTML-escaped. `{{if .URL}}` drops the sentence when a message has no link. Email only: an SMS gets no
 * second pass, so it would show the braces.
 */
export const LINK_FALLBACK =
  '{{"{{if .URL}}"}}If the button doesn\'t work, copy this link: {{"{{.URL}}"}}{{"{{end}}"}}';

/** The message types ZITADEL sends by email, with a button. `verifyphone` goes by SMS only and has no link. */
export const EMAIL_MESSAGE_TYPES = MESSAGE_TEXT_TYPES.filter((type) => type !== 'verifyphone');

const withLink = (body: string): string => `${body} ${LINK_FALLBACK}`;

/**
 * The Business OS text of every message: short, plain sentences. Every field is non-empty: the PUT removes a field it
 * is sent empty. ZITADEL escapes the text, so it carries no markup. The one link is the button's own address, which
 * every email repeats as text at the end (LINK_FALLBACK).
 *
 * A code is offered only where a user can type it into the page they are already on (an email or phone confirmation
 * they started while signing in). The init and invite pages need the user id from the link, and the reset request
 * page has no code field (infra/login/patches/reset.patch), so a typed code would go nowhere.
 */
export const BOS_MESSAGE_TEXTS: Record<MessageTextType, MessageText> = {
  init: {
    title: 'Set up your Business OS account',
    preHeader: 'Choose a password to get started.',
    subject: 'Set up your Business OS account',
    greeting: GREETING,
    text: withLink(
      'An account was created for you. Your username is {{.PreferredLoginName}}. ' +
        'Use the button to choose a password. ' +
        'Not expecting this? You can ignore this email.',
    ),
    buttonText: 'Set up account',
    footerText: FOOTER,
  },
  passwordreset: {
    title: 'Reset your password',
    preHeader: 'Choose a new Business OS password.',
    subject: 'Reset your Business OS password',
    greeting: GREETING,
    text: withLink(
      'Use the button to choose a new password. ' +
        'Did not ask for this? Ignore this email. Your password stays the same.',
    ),
    buttonText: 'Reset password',
    footerText: FOOTER,
  },
  verifyemail: {
    title: 'Confirm your email address',
    preHeader: 'Confirm this address for Business OS.',
    subject: 'Confirm your email address for Business OS',
    greeting: GREETING,
    text: withLink(
      'Use the button to confirm this email address. ' +
        'Or enter this code: {{.Code}}. ' +
        'Did not add this address? Ignore this email.',
    ),
    buttonText: 'Confirm email',
    footerText: FOOTER,
  },
  verifyphone: {
    title: 'Confirm your phone number',
    preHeader: 'Your code to confirm your phone number.',
    subject: 'Confirm your phone number for Business OS',
    greeting: GREETING,
    text: 'Your Business OS code is {{.Code}}.',
    buttonText: 'Confirm phone number',
    footerText: FOOTER,
  },
  verifyemailotp: {
    title: 'Your sign-in code',
    preHeader: 'Your code to sign in to Business OS.',
    subject: 'Your Business OS sign-in code',
    greeting: GREETING,
    text: withLink(
      'Your sign-in code is {{.OTP}}. It expires in a few minutes. ' +
        'Did not try to sign in? Change your password.',
    ),
    buttonText: 'Sign in',
    footerText: FOOTER,
  },
  domainclaimed: {
    title: 'Your username has changed',
    preHeader: 'Sign in with your temporary username.',
    subject: 'Your Business OS username has changed',
    greeting: GREETING,
    text: withLink(
      'Another organization now manages {{.Domain}}. ' +
        'Sign in with the temporary username {{.TempUsername}}. ' +
        'You will then be asked for a new email address.',
    ),
    buttonText: 'Sign in',
    footerText: FOOTER,
  },
  passwordless_registration: {
    title: 'Add a passkey',
    preHeader: 'Sign in with your device instead of a password.',
    subject: 'Add a passkey to your Business OS account',
    greeting: GREETING,
    text: withLink('Use the button to add a passkey. Did not ask for this? Ignore this email.'),
    buttonText: 'Add passkey',
    footerText: FOOTER,
  },
  password_change: {
    title: 'Your password was changed',
    preHeader: 'Your Business OS password was just changed.',
    subject: 'Your Business OS password was changed',
    greeting: GREETING,
    text: withLink(
      'Your password was just changed. If this was you, there is nothing to do. ' +
        'If not, reset your password now and tell your administrator.',
    ),
    buttonText: 'Sign in',
    footerText: FOOTER,
  },
  invite_user: {
    title: 'You are invited to Business OS',
    preHeader: 'Accept your invite and choose a password.',
    subject: 'You are invited to Business OS',
    greeting: GREETING,
    text: withLink(
      'Your team invited you to Business OS. ' +
        'Use the button to accept and choose a password. ' +
        'Not expecting this? You can ignore this email.',
    ),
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

const SHIPPED_MESSAGE_TEXTS = [V053_MESSAGE_TEXTS, V054_MESSAGE_TEXTS] as const;

/**
 * The text bootstrap stores: each field that is empty, still ZITADEL's built-in for that language, still what ZITADEL
 * stored for that language when it created the instance, or a value an earlier Business OS release wrote (the v0.5.2
 * fill, or the v0.5.3 or v0.5.4 text for that message) gets the Business OS text; anything else was set in the console
 * and stays. A value ZITADEL seeded for one language is an edit in another.
 */
export function brandedMessageText(
  type: MessageTextType,
  current: MessageText,
  builtIn: MessageText,
  language: string,
): MessageText {
  const seeded = ZITADEL_SEEDED_MESSAGE_TEXTS[type]?.[language];
  const ours = BOS_MESSAGE_TEXTS[type];
  const next = { ...current };
  for (const field of MESSAGE_TEXT_FIELDS) {
    const value = current[field];
    const untouched =
      value === '' ||
      value === builtIn[field] ||
      value === seeded?.[field] ||
      PREVIOUS_BOS_VALUES[field].includes(value) ||
      SHIPPED_MESSAGE_TEXTS.some((shipped) => value === shipped[type][field]);
    if (untouched) next[field] = ours[field];
  }
  return next;
}
