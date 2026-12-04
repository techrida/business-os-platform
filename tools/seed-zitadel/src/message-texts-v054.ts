import type { MessageText, MessageTextType } from './message-texts.js';

/**
 * What v0.5.4 wrote (v0.5.5 wrote the same), frozen as literals. A field still holding one of these was never edited
 * in the console, so bootstrap replaces it with the current Business OS text. Never edit these strings: they must
 * match what live instances hold.
 */
export const V054_MESSAGE_TEXTS: Record<MessageTextType, MessageText> = {
  init: {
    title: 'Set up your Business OS account',
    preHeader: 'Choose a password to get started.',
    subject: 'Set up your Business OS account',
    greeting: 'Hello {{.DisplayName}},',
    text: 'An account was created for you. Your username is {{.PreferredLoginName}}. Use the button to choose a password. Not expecting this? You can ignore this email.',
    buttonText: 'Set up account',
    footerText: 'Sent by Business OS',
  },
  passwordreset: {
    title: 'Reset your password',
    preHeader: 'Choose a new Business OS password.',
    subject: 'Reset your Business OS password',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Use the button to choose a new password. Did not ask for this? Ignore this email. Your password stays the same.',
    buttonText: 'Reset password',
    footerText: 'Sent by Business OS',
  },
  verifyemail: {
    title: 'Confirm your email address',
    preHeader: 'Confirm this address for Business OS.',
    subject: 'Confirm your email address for Business OS',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Use the button to confirm this email address. Or enter this code: {{.Code}}. Did not add this address? Ignore this email.',
    buttonText: 'Confirm email',
    footerText: 'Sent by Business OS',
  },
  verifyphone: {
    title: 'Confirm your phone number',
    preHeader: 'Your code to confirm your phone number.',
    subject: 'Confirm your phone number for Business OS',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Your Business OS code is {{.Code}}.',
    buttonText: 'Confirm phone number',
    footerText: 'Sent by Business OS',
  },
  verifyemailotp: {
    title: 'Your sign-in code',
    preHeader: 'Your code to sign in to Business OS.',
    subject: 'Your Business OS sign-in code',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Your sign-in code is {{.OTP}}. It expires in a few minutes. Did not try to sign in? Change your password.',
    buttonText: 'Sign in',
    footerText: 'Sent by Business OS',
  },
  domainclaimed: {
    title: 'Your username has changed',
    preHeader: 'Sign in with your temporary username.',
    subject: 'Your Business OS username has changed',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Another organization now manages {{.Domain}}. Sign in with the temporary username {{.TempUsername}}. You will then be asked for a new email address.',
    buttonText: 'Sign in',
    footerText: 'Sent by Business OS',
  },
  passwordless_registration: {
    title: 'Add a passkey',
    preHeader: 'Sign in with your device instead of a password.',
    subject: 'Add a passkey to your Business OS account',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Use the button to add a passkey. Did not ask for this? Ignore this email.',
    buttonText: 'Add passkey',
    footerText: 'Sent by Business OS',
  },
  password_change: {
    title: 'Your password was changed',
    preHeader: 'Your Business OS password was just changed.',
    subject: 'Your Business OS password was changed',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Your password was just changed. If this was you, there is nothing to do. If not, reset your password now and tell your administrator.',
    buttonText: 'Sign in',
    footerText: 'Sent by Business OS',
  },
  invite_user: {
    title: 'You are invited to Business OS',
    preHeader: 'Accept your invite and choose a password.',
    subject: 'You are invited to Business OS',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Your team invited you to Business OS. Use the button to accept and choose a password. Not expecting this? You can ignore this email.',
    buttonText: 'Accept invite',
    footerText: 'Sent by Business OS',
  },
};
