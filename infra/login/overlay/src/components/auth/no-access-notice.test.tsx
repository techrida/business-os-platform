import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it } from 'vitest';

import de from '../../../locales/de.json';
import en from '../../../locales/en.json';
import { NoAccessNotice } from './no-access-notice';

afterEach(cleanup);

function renderNotice(locale: 'en' | 'de', requestId?: string) {
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : de}>
      <NoAccessNotice requestId={requestId} />
    </NextIntlClientProvider>,
  );
}

describe('no-access notice', () => {
  it('tells the user to ask for a role and resumes the same sign-in request as someone else', () => {
    renderNotice('en', 'oidc_123');

    expect(screen.getByRole('heading', { name: "You don't have access yet" })).toBeTruthy();
    expect(
      screen.getByText(
        "Your account doesn't have access to Business OS yet. Ask your administrator to give you a role.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Sign in with a different account' }).getAttribute('href'),
    ).toBe('/loginname?requestId=oidc_123');
  });

  it('has German copy', () => {
    renderNotice('de', 'saml_456');

    expect(screen.getByRole('heading', { name: 'Sie haben noch keinen Zugriff' })).toBeTruthy();
    expect(
      screen.getByText(
        'Ihr Konto hat noch keinen Zugriff auf Business OS. Bitten Sie Ihre Administration, Ihnen eine Rolle zuzuweisen.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Mit einem anderen Konto anmelden' }).getAttribute('href'),
    ).toBe('/loginname?requestId=saml_456');
  });

  it('links to a plain sign-in without a request', () => {
    renderNotice('en');

    expect(
      screen.getByRole('link', { name: 'Sign in with a different account' }).getAttribute('href'),
    ).toBe('/loginname');
  });
});
