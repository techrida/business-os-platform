import {
  DEFAULT_BRAND_COLOUR,
  DEFAULT_DOCUMENT_STYLE,
  deriveBrandPalette,
  DOCUMENT_SETTING_DEFAULTS,
  EMPTY_SNAPSHOT_COMPANY_PROFILE,
  logoBackgroundHex,
} from '@bos/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  buildDocumentStyleSnapshot,
  buildIssuer,
  DocumentLogoUnavailableError,
  DocumentStyleInvalidError,
  IssuerIncompleteError,
  parseStoredDocumentStyle,
  type IssuerSettings,
} from './issuer';
import { renderQuotationHtml } from './quotation-html';
import { sampleQuotationView } from './sample-view';

const scope = { tenantId: 't-1', organizationId: 'o-1' };
const address = { line: 'Kupondole', city: 'Lalitpur', country: 'NP' };

function fakeSettings(values: Record<string, unknown>) {
  const asked: { scope: unknown; key: string }[] = [];
  const settings = {
    get: (s: unknown, key: string) => {
      asked.push({ scope: s, key });
      return Promise.resolve(values[key]);
    },
  } as unknown as IssuerSettings;
  return { settings, asked };
}

describe('buildIssuer', () => {
  it('joins the legal name with the entity settings, read for the entity scope', async () => {
    const { settings, asked } = fakeSettings({
      'entity.pan_vat_no': '301234567',
      'entity.address': address,
    });
    await expect(buildIssuer(settings, scope, 'Techrida Pvt. Ltd.')).resolves.toEqual({
      legalName: 'Techrida Pvt. Ltd.',
      panVatNo: '301234567',
      address,
    });
    expect(asked.map((a) => a.key).sort()).toEqual(['entity.address', 'entity.pan_vat_no']);
    expect(asked.every((a) => a.scope === scope)).toBe(true);
  });

  it('prints no number when none is set, and still builds the block', async () => {
    const { settings } = fakeSettings({ 'entity.pan_vat_no': null, 'entity.address': address });
    await expect(buildIssuer(settings, scope, 'Techrida')).resolves.toMatchObject({
      panVatNo: null,
    });
  });

  it.each([
    null,
    undefined,
    {},
    { line: 'x', city: 'y', country: 'Nepal' },
    { line1: 'x', city: 'y', country: 'NP' },
  ])('refuses with a typed error when the address is %j', async (bad) => {
    const { settings } = fakeSettings({ 'entity.pan_vat_no': null, 'entity.address': bad });
    const error = await buildIssuer(settings, scope, 'Techrida').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IssuerIncompleteError);
    expect(error).toMatchObject({ kind: 'issuer_incomplete', missing: 'address' });
  });
});

describe('buildDocumentStyleSnapshot', () => {
  const at = new Date('2026-11-09T06:00:00.000Z');
  const settingsOf = (over: Record<string, unknown> = {}) =>
    fakeSettings({ ...DOCUMENT_SETTING_DEFAULTS, 'entity.pan_vat_no': '301234567', ...over });

  it('reads the five settings for the entity scope and stamps the capture time', async () => {
    const { settings, asked } = settingsOf({
      'document.style': { layout: 'ledger', primaryColour: '#0F766E' },
      'format.number_systems': { NPR: 'international', INR: 'south_asian', USD: 'south_asian' },
      'format.date': 'dd/MM/yyyy',
    });
    await expect(buildDocumentStyleSnapshot(settings, scope, at)).resolves.toEqual({
      style: { layout: 'ledger', primaryColour: '#0f766e' },
      profile: { ...EMPTY_SNAPSHOT_COMPANY_PROFILE, panVatNo: '301234567' },
      numberSystems: { NPR: 'international', INR: 'south_asian', USD: 'south_asian' },
      dateFormat: 'dd/MM/yyyy',
      capturedAt: '2026-11-09T06:00:00.000Z',
    });
    expect(asked.map((a) => a.key).sort()).toEqual([
      'document.style',
      'entity.pan_vat_no',
      'entity.profile',
      'format.date',
      'format.number_systems',
    ]);
    expect(asked.every((a) => a.scope === scope)).toBe(true);
  });

  it('carries the profile display name, and prefers the profile PAN/VAT number to the entity setting', async () => {
    const { settings } = settingsOf({
      'entity.profile': {
        ...DOCUMENT_SETTING_DEFAULTS['entity.profile'],
        displayName: 'Techrida Nepal',
        panVatNo: '999999999',
      },
    });
    const snapshot = await buildDocumentStyleSnapshot(settings, scope, at);
    expect(snapshot.profile).toMatchObject({
      displayName: 'Techrida Nepal',
      panVatNo: '999999999',
    });
  });

  it('refuses a profile saved before phones carried their country (FX9: no tolerant read)', async () => {
    const { settings } = settingsOf({
      'entity.profile': {
        ...DOCUMENT_SETTING_DEFAULTS['entity.profile'],
        phones: ['01-4123456', 'main office'],
      },
    });
    const error = await buildDocumentStyleSnapshot(settings, scope, at).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DocumentStyleInvalidError);
  });

  it('prints no number for an entity PAN that is not nine digits, rather than freezing it', async () => {
    const { settings } = settingsOf({ 'entity.pan_vat_no': '12-34567' });
    const snapshot = await buildDocumentStyleSnapshot(settings, scope, at);
    expect(snapshot.profile.panVatNo).toBeNull();
  });

  it('freezes each phone as its E.164 number, and the issuer block prints it for its country (FX9)', async () => {
    const { settings } = settingsOf({
      'entity.profile': {
        ...DOCUMENT_SETTING_DEFAULTS['entity.profile'],
        phones: [
          { country: 'US', e164: '+14155552671', label: 'work' },
          { country: 'NP', e164: '+97714123456', label: 'landline' },
          { country: 'NP', e164: '+9779812345678' },
        ],
      },
    });
    const snapshot = await buildDocumentStyleSnapshot(settings, scope, at);
    expect(snapshot.profile.phones).toEqual(['+14155552671', '+97714123456', '+9779812345678']);
    const html = renderQuotationHtml(sampleQuotationView(), { snapshot });
    const tel = /<div class="foot-col foot-col--tel">[\s\S]*?<\/div><\/div>/.exec(html)?.[0] ?? '';
    // A foreign number prints in international format; Nepal keeps FX8's mobile and area-code forms.
    expect(tel).toContain('<div>+1 415 555 2671</div>');
    expect(tel).toContain('<div>+977 1-4123456</div>');
    expect(tel).toContain('<div>+977 9812345678</div>');
    expect(tel).not.toContain('+14155552671');
  });

  it('leaves the number empty when neither the profile nor the entity has one', async () => {
    const { settings } = settingsOf({ 'entity.pan_vat_no': null });
    const snapshot = await buildDocumentStyleSnapshot(settings, scope, at);
    expect(snapshot.profile.panVatNo).toBeNull();
  });

  it.each([
    ['document.style', { layout: 'banded', primaryColour: 'red' }],
    ['document.style', null],
    ['entity.profile', { displayName: 'x' }],
    ['entity.profile', undefined],
    ['format.number_systems', { NPR: 'metric', INR: 'south_asian', USD: 'south_asian' }],
    ['format.date', 'yy-dd'],
  ])('refuses with a typed error when %s is %j', async (key, bad) => {
    const { settings } = settingsOf({ [key]: bad });
    const error = await buildDocumentStyleSnapshot(settings, scope, at).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DocumentStyleInvalidError);
    expect(error).toMatchObject({ kind: 'document_style_invalid' });
  });

  describe('freezes the logo as bytes (U12)', () => {
    const DOC_ID = '0b8f7c1e-3d2a-4f5b-9c6d-7e8f9a0b1c2d';
    const RESOLVED = 'data:image/png;base64,UkVTT0xWRUQ=';
    const LEGACY = 'data:image/jpeg;base64,TEVHQUNZ';
    const profileWith = (over: Record<string, unknown>) =>
      settingsOf({ 'entity.profile': { ...DOCUMENT_SETTING_DEFAULTS['entity.profile'], ...over } });

    it('freezes the bytes the resolver returns for the referenced document', async () => {
      const { settings } = profileWith({ logoDocumentId: DOC_ID, legacyLogoDataUrl: LEGACY });
      const resolveLogo = vi.fn(() => Promise.resolve(RESOLVED));
      const snapshot = await buildDocumentStyleSnapshot(settings, scope, at, resolveLogo);
      // The default layout is banded: the logo is chosen for its band (the primary colour), with the variants named.
      expect(resolveLogo).toHaveBeenCalledWith(DOC_ID, {
        colour: logoBackgroundHex(DEFAULT_DOCUMENT_STYLE),
        onDarkDocumentId: null,
        onLightDocumentId: null,
      });
      expect(snapshot.profile.logoDataUrl).toBe(RESOLVED);
      expect(snapshot.profile).not.toHaveProperty('logoDocumentId');
      expect(snapshot.profile).not.toHaveProperty('legacyLogoDataUrl');
    });

    it.each([
      ['banded', DEFAULT_BRAND_COLOUR, deriveBrandPalette(DEFAULT_BRAND_COLOUR).primary],
      ['tinted', DEFAULT_BRAND_COLOUR, deriveBrandPalette(DEFAULT_BRAND_COLOUR).tint],
      ['ledger', DEFAULT_BRAND_COLOUR, '#ffffff'],
      ['duo-cards', DEFAULT_BRAND_COLOUR, '#ffffff'],
      ['side-labels', DEFAULT_BRAND_COLOUR, '#ffffff'],
    ])(
      "asks for the logo for the %s layout's own header colour, and passes both variants",
      async (layout, primaryColour, colour) => {
        const ON_DARK = '11111111-1111-4111-8111-111111111111';
        const ON_LIGHT = '22222222-2222-4222-8222-222222222222';
        const { settings } = settingsOf({
          'document.style': { layout, primaryColour },
          'entity.profile': {
            ...DOCUMENT_SETTING_DEFAULTS['entity.profile'],
            logoDocumentId: DOC_ID,
            logoOnDarkDocumentId: ON_DARK,
            logoOnLightDocumentId: ON_LIGHT,
          },
        });
        const resolveLogo = vi.fn(() => Promise.resolve(RESOLVED));
        await buildDocumentStyleSnapshot(settings, scope, at, resolveLogo);
        expect(resolveLogo).toHaveBeenCalledWith(DOC_ID, {
          colour,
          onDarkDocumentId: ON_DARK,
          onLightDocumentId: ON_LIGHT,
        });
      },
    );

    it('falls back to the legacy logo when the resolver finds nothing', async () => {
      const { settings } = profileWith({ logoDocumentId: DOC_ID, legacyLogoDataUrl: LEGACY });
      const snapshot = await buildDocumentStyleSnapshot(settings, scope, at, () =>
        Promise.resolve(null),
      );
      expect(snapshot.profile.logoDataUrl).toBe(LEGACY);
    });

    it('freezes no logo when neither the document nor a legacy logo has bytes', async () => {
      const { settings } = profileWith({ logoDocumentId: DOC_ID });
      const snapshot = await buildDocumentStyleSnapshot(settings, scope, at, () =>
        Promise.resolve(null),
      );
      expect(snapshot.profile.logoDataUrl).toBeNull();
    });

    it('uses the legacy logo without calling the resolver when no document is referenced', async () => {
      const { settings } = profileWith({ legacyLogoDataUrl: LEGACY });
      const resolveLogo = vi.fn(() => Promise.reject(new Error('must not be called')));
      const snapshot = await buildDocumentStyleSnapshot(settings, scope, at, resolveLogo);
      expect(resolveLogo).not.toHaveBeenCalled();
      expect(snapshot.profile.logoDataUrl).toBe(LEGACY);
    });

    it('uses the legacy logo with the default resolver (nothing wired yet)', async () => {
      const { settings } = profileWith({ logoDocumentId: DOC_ID, legacyLogoDataUrl: LEGACY });
      const snapshot = await buildDocumentStyleSnapshot(settings, scope, at);
      expect(snapshot.profile.logoDataUrl).toBe(LEGACY);
    });

    it('refuses with a typed error, carrying nothing of the cause, when the resolver throws for a referenced logo', async () => {
      const { settings } = profileWith({ logoDocumentId: DOC_ID, legacyLogoDataUrl: LEGACY });
      const error = await buildDocumentStyleSnapshot(settings, scope, at, () =>
        Promise.reject(new Error('s3://secret-bucket/key denied')),
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DocumentLogoUnavailableError);
      expect(error).toMatchObject({ kind: 'document_logo_unavailable' });
      expect(String((error as Error).message)).not.toContain('secret');
      expect((error as Error).cause).toBeUndefined();
    });

    it('refuses a resolved value that is not a logo data URL rather than freezing it', async () => {
      const { settings } = profileWith({ logoDocumentId: DOC_ID });
      const error = await buildDocumentStyleSnapshot(settings, scope, at, () =>
        Promise.resolve('https://example.com/logo.png'),
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DocumentStyleInvalidError);
    });
  });

  describe('freezes the signature as bytes', () => {
    const SIG_DOC = '5e4a9c82-6b13-4f07-9f22-0c01b4d39a51';
    const SIG = 'data:image/png;base64,U0lH';
    const profileWith = (over: Record<string, unknown>) =>
      settingsOf({ 'entity.profile': { ...DOCUMENT_SETTING_DEFAULTS['entity.profile'], ...over } });

    it('freezes the bytes the signature resolver returns', async () => {
      const { settings } = profileWith({ signatureDocumentId: SIG_DOC });
      const resolveSignature = vi.fn(() => Promise.resolve(SIG));
      const snapshot = await buildDocumentStyleSnapshot(
        settings,
        scope,
        at,
        undefined,
        resolveSignature,
      );
      expect(resolveSignature).toHaveBeenCalledOnce();
      expect(resolveSignature).toHaveBeenCalledWith(SIG_DOC);
      expect(snapshot.profile.signatureDataUrl).toBe(SIG);
      expect(snapshot.profile).not.toHaveProperty('signatureDocumentId');
    });

    it('never asks for a signature when the profile names none', async () => {
      const { settings } = profileWith({});
      const resolveSignature = vi.fn(() => Promise.resolve(SIG));
      const snapshot = await buildDocumentStyleSnapshot(
        settings,
        scope,
        at,
        undefined,
        resolveSignature,
      );
      expect(resolveSignature).not.toHaveBeenCalled();
      expect(snapshot.profile).not.toHaveProperty('signatureDataUrl');
    });

    it('fails with document_logo_unavailable when the signature cannot be read', async () => {
      const { settings } = profileWith({ signatureDocumentId: SIG_DOC });
      const resolveSignature = () =>
        Promise.reject(new Error('disk gone: /srv/files/private/sign.png'));
      const error = await buildDocumentStyleSnapshot(
        settings,
        scope,
        at,
        undefined,
        resolveSignature,
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DocumentLogoUnavailableError);
      expect((error as Error).message).not.toContain('/srv/files');
    });
  });
});

describe('parseStoredDocumentStyle', () => {
  it('returns a valid snapshot and refuses anything else with the typed error', () => {
    const ok = {
      style: { layout: 'banded', primaryColour: '#1d4ed8' },
      profile: EMPTY_SNAPSHOT_COMPANY_PROFILE,
      numberSystem: 'south_asian',
      capturedAt: '2026-11-09T06:00:00.000Z',
    };
    expect(parseStoredDocumentStyle(ok)).toEqual(ok);
    // A snapshot stored before U12 holds its logo bytes and still reads back unchanged.
    const withLogo = {
      ...ok,
      profile: { ...ok.profile, logoDataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
    };
    expect(parseStoredDocumentStyle(withLogo)).toEqual(withLogo);
    // The setting shape (a document reference) is not a frozen profile.
    expect(() =>
      parseStoredDocumentStyle({ ...ok, profile: DOCUMENT_SETTING_DEFAULTS['entity.profile'] }),
    ).toThrow(DocumentStyleInvalidError);
    for (const bad of [null, 'x', {}, { ...ok, extra: 1 }, { ...ok, capturedAt: 'yesterday' }]) {
      expect(() => parseStoredDocumentStyle(bad)).toThrow(DocumentStyleInvalidError);
    }
  });
});
