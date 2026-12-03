import type { MessageText, MessageTextType } from './message-texts.js';

/**
 * What v0.5.3 wrote, frozen as literals. A field still holding one of these was never edited in the console, so
 * bootstrap replaces it with the current Business OS text. Never edit these strings: they must match what live
 * instances hold.
 */
export const V053_MESSAGE_TEXTS: Record<MessageTextType, MessageText> = {
  init: {
    title: 'Set up your Business OS account',
    preHeader: 'Choose a password and sign in for the first time.',
    subject: 'Set up your Business OS account',
    greeting: 'Hello {{.DisplayName}},',
    text: 'An account has been created for you in Business OS. Your username is {{.PreferredLoginName}}. Click the button below to choose a password and finish setting it up. If the button does not work, use this code: {{.Code}}. If you were not expecting this email, you can ignore it.',
    buttonText: 'Set up my account',
    footerText: 'Sent by Business OS',
  },
  passwordreset: {
    title: 'Reset your password',
    preHeader: 'Choose a new password for your Business OS account.',
    subject: 'Reset your Business OS password',
    greeting: 'Hello {{.DisplayName}},',
    text: 'We received a request to reset your Business OS password. Click the button below to choose a new one. If the button does not work, use this code: {{.Code}}. If you did not ask for this, you can ignore this email. Your password stays the same.',
    buttonText: 'Reset password',
    footerText: 'Sent by Business OS',
  },
  verifyemail: {
    title: 'Confirm your email address',
    preHeader: 'One click to confirm this address for Business OS.',
    subject: 'Confirm your email address for Business OS',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Please confirm that this email address belongs to your Business OS account. If the button does not work, use this code: {{.Code}}. If you did not add this address, you can ignore this email.',
    buttonText: 'Confirm email address',
    footerText: 'Sent by Business OS',
  },
  verifyphone: {
    title: 'Confirm your phone number',
    preHeader: 'Your Business OS code to confirm your phone number.',
    subject: 'Confirm your phone number for Business OS',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Your Business OS code to confirm this phone number is {{.Code}}.',
    buttonText: 'Confirm phone number',
    footerText: 'Sent by Business OS',
  },
  verifyemailotp: {
    title: 'Your sign-in code',
    preHeader: 'Use this code to finish signing in to Business OS.',
    subject: 'Your Business OS sign-in code',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Your sign-in code is {{.OTP}}. It expires in a few minutes, or click the button below instead. If you did not try to sign in, you can ignore this email, but consider changing your password.',
    buttonText: 'Sign in',
    footerText: 'Sent by Business OS',
  },
  domainclaimed: {
    title: 'Your username has changed',
    preHeader: 'Sign in with your temporary username and update your email.',
    subject: 'Your Business OS username has changed',
    greeting: 'Hello {{.DisplayName}},',
    text: 'The domain {{.Domain}} is now managed by an organization that your account does not belong to. Until you change your email address, sign in with the temporary username {{.TempUsername}}. You will be asked for a new email address when you sign in.',
    buttonText: 'Sign in',
    footerText: 'Sent by Business OS',
  },
  passwordless_registration: {
    title: 'Add a passkey',
    preHeader: 'Sign in to Business OS with your device instead of a password.',
    subject: 'Add a passkey to your Business OS account',
    greeting: 'Hello {{.DisplayName}},',
    text: 'We received a request to add a passkey to your Business OS account. Click the button below to set it up on your device. If you did not ask for this, you can ignore this email.',
    buttonText: 'Add passkey',
    footerText: 'Sent by Business OS',
  },
  password_change: {
    title: 'Your password was changed',
    preHeader: 'The password for your Business OS account was just changed.',
    subject: 'Your Business OS password was changed',
    greeting: 'Hello {{.DisplayName}},',
    text: 'The password for your Business OS account was just changed. If you did this, there is nothing else to do. If you did not, reset your password right away and let your administrator know.',
    buttonText: 'Sign in',
    footerText: 'Sent by Business OS',
  },
  invite_user: {
    title: 'You are invited to Business OS',
    preHeader: 'Accept your invite, choose a password and sign in.',
    subject: 'You are invited to Business OS',
    greeting: 'Hello {{.DisplayName}},',
    text: 'You have been invited to join your team on Business OS. Click the button below to accept the invite, choose a password and sign in. If you were not expecting this invite, you can ignore this email.',
    buttonText: 'Accept invite',
    footerText: 'Sent by Business OS',
  },
};
