import { describe, expect, it } from 'vitest';

import {
  BOS_MESSAGE_TEXTS,
  EMAIL_MESSAGE_TYPES,
  LINK_FALLBACK,
  MESSAGE_ARGS,
  MESSAGE_TEXT_FIELDS,
  MESSAGE_TEXT_TYPES,
  brandedMessageText,
  type MessageText,
} from './message-texts.js';

const entries = MESSAGE_TEXT_TYPES.flatMap((type) =>
  MESSAGE_TEXT_FIELDS.map((field) => [type, field, BOS_MESSAGE_TEXTS[type][field]] as const),
);

/** A text without the link sentence at its end: ZITADEL's second render pass fills that one, not the text's own. */
const withoutLink = (text: string): string =>
  text.endsWith(` ${LINK_FALLBACK}`) ? text.slice(0, -LINK_FALLBACK.length - 1) : text;

describe('Business OS message texts', () => {
  it.each(entries)('%s.%s never mentions ZITADEL or ApplicationName', (_type, _field, value) => {
    expect(value).not.toMatch(/zitadel|ApplicationName/i);
  });

  it.each(entries)('%s.%s is not empty (the PUT would delete it)', (_type, _field, value) => {
    expect(value.trim()).not.toBe('');
  });

  it.each(entries)(
    '%s.%s uses only placeholders ZITADEL fills for that message',
    (type, field, value) => {
      if (field === 'text') value = withoutLink(value);
      const used = [...value.matchAll(/\{\{\s*\.(\w+)\s*\}\}/g)].map((m) => m[1]);
      for (const name of used) expect(MESSAGE_ARGS[type]).toContain(name);
      // Anything template-like that is not a plain {{.Name}} would be a typo ZITADEL cannot render.
      expect(value.replace(/\{\{\s*\.\w+\s*\}\}/g, '')).not.toMatch(/\{\{|\}\}/);
    },
  );

  it.each(MESSAGE_TEXT_TYPES)(
    '%s subject and title carry no quotes (sent outside the HTML escaping)',
    (type) => {
      expect(BOS_MESSAGE_TEXTS[type].subject).not.toMatch(/['"’]/);
      expect(BOS_MESSAGE_TEXTS[type].title).not.toMatch(/['"’]/);
    },
  );

  it.each(MESSAGE_TEXT_TYPES)('%s body is short plain sentences of 12 words or fewer', (type) => {
    // A placeholder counts as one word, and its dot is not a sentence end. The link sentence at the end is not counted.
    const text = withoutLink(BOS_MESSAGE_TEXTS[type].text).replace(/\{\{\s*\.\w+\s*\}\}/g, 'X');
    const sentences = text.split(/[.?!](?:\s|$)/).filter((s) => s.trim() !== '');
    for (const sentence of sentences) {
      expect(sentence.trim().split(/\s+/).length, sentence).toBeLessThanOrEqual(12);
    }
    expect(sentences.length).toBeLessThanOrEqual(5);
  });

  it('offers a code only where the user can type it: never in the init, invite or reset email', () => {
    for (const type of ['verifyemail', 'verifyphone'] as const) {
      expect(BOS_MESSAGE_TEXTS[type].text).toContain('{{.Code}}');
    }
    // Their pages need the user id from the link, or have no code field, so a typed code goes nowhere.
    for (const type of ['init', 'invite_user', 'passwordreset'] as const) {
      expect(JSON.stringify(BOS_MESSAGE_TEXTS[type])).not.toMatch(/Code|code/);
    }
    expect(BOS_MESSAGE_TEXTS.verifyemailotp.text).toContain('{{.OTP}}');
    expect(BOS_MESSAGE_TEXTS.domainclaimed.text).toContain('{{.TempUsername}}');
  });
});

describe('link fallback', () => {
  /** The text's own pass in ZITADEL (go-i18n, text/template): a quoted string literal prints as its contents. */
  const firstPass = (text: string): string => text.replace(/\{\{"([^"]*)"\}\}/g, '$1');

  it.each(EMAIL_MESSAGE_TYPES)('%s email ends with the button link as plain text', (type) => {
    const text = BOS_MESSAGE_TEXTS[type].text;
    expect(text.endsWith(` ${LINK_FALLBACK}`)).toBe(true);
    // What the second pass sees: the button address, only when the message has one.
    expect(firstPass(text)).toMatch(
      / \{\{if \.URL\}\}If the button doesn't work, copy this link: \{\{\.URL\}\}\{\{end\}\}$/,
    );
    // No placeholder for the second pass anywhere else in the email: it would be filled from the template data.
    for (const field of MESSAGE_TEXT_FIELDS) {
      const value =
        field === 'text' ? text.slice(0, -LINK_FALLBACK.length) : BOS_MESSAGE_TEXTS[type][field];
      expect(firstPass(value), field).toBe(value);
    }
  });

  it('is left out of the SMS-only phone confirmation, which gets no second pass', () => {
    expect(EMAIL_MESSAGE_TYPES).not.toContain('verifyphone');
    expect(JSON.stringify(BOS_MESSAGE_TEXTS.verifyphone)).not.toMatch(/URL|link/i);
  });
});

describe('brandedMessageText', () => {
  const builtIn: MessageText = {
    title: 'Invitation to {{.ApplicationName}}',
    preHeader: 'Invitation to {{.ApplicationName}}',
    subject: 'Invitation to {{.ApplicationName}}',
    greeting: 'Hello {{.DisplayName}},',
    text: 'Your user has been invited to {{.ApplicationName}}.',
    buttonText: 'Accept invite',
    footerText: '',
  };

  it('replaces built-in, empty and earlier Business OS values, keeps the rest', () => {
    const current: MessageText = {
      ...builtIn,
      preHeader: '',
      buttonText: 'Business OS',
      text: 'Join Techrida on Business OS.',
    };
    expect(brandedMessageText('invite_user', current, builtIn, 'en')).toEqual({
      ...BOS_MESSAGE_TEXTS.invite_user,
      text: 'Join Techrida on Business OS.',
    });
  });

  it('is stable: applying it to its own result changes nothing', () => {
    const once = brandedMessageText('invite_user', builtIn, builtIn, 'en');
    expect(brandedMessageText('invite_user', once, builtIn, 'en')).toEqual(once);
  });

  it('replaces what ZITADEL seeded for that language only: the same words in another language are an edit', () => {
    const resetBuiltIn: MessageText = { ...builtIn, subject: 'Reset password' };
    // ZITADEL seeds this subject for German. An admin typing it into the French text has edited that text.
    const seededGerman: MessageText = { ...resetBuiltIn, subject: 'Passwort zurücksetzen' };
    expect(brandedMessageText('passwordreset', seededGerman, resetBuiltIn, 'de').subject).toBe(
      BOS_MESSAGE_TEXTS.passwordreset.subject,
    );
    expect(brandedMessageText('passwordreset', seededGerman, resetBuiltIn, 'fr').subject).toBe(
      'Passwort zurücksetzen',
    );
  });
});
