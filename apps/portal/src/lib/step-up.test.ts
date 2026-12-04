import { describe, expect, it } from 'vitest';

import { STEP_UP_REQUIRED, stepUpLoginUrl } from './step-up';

describe('stepUpLoginUrl', () => {
  it('asks for a fresh sign-in with prompt=login and max_age=0', () => {
    const url = new URL(stepUpLoginUrl('/invoices?profile=security'), 'https://portal.test');
    expect(url.pathname).toBe('/auth/login');
    expect(url.searchParams.get('prompt')).toBe('login');
    expect(url.searchParams.get('max_age')).toBe('0');
    expect(url.searchParams.get('returnTo')).toBe('/invoices?profile=security');
  });

  it('encodes the return path so its query stays inside returnTo', () => {
    expect(stepUpLoginUrl('/vendor/bills?profile=security&x=1')).toBe(
      '/auth/login?prompt=login&max_age=0&returnTo=%2Fvendor%2Fbills%3Fprofile%3Dsecurity%26x%3D1',
    );
  });

  it("names the API's code for a step needing a recent sign-in", () => {
    expect(STEP_UP_REQUIRED).toBe('step_up_required');
  });
});
