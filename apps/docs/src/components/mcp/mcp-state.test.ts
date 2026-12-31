import { describe, expect, it } from 'vitest';
import {
  getMcpErrorCopy,
  isSafeRedirectTarget,
  parseCompleteResponse,
  readCallbackParams,
  readErrorParams,
  sanitizeReferenceValue,
  truncatePlainText,
} from './mcp-state';

describe('readCallbackParams', () => {
  it('reads and trims callback query values', () => {
    const params = new URLSearchParams({
      code: ' abc123 ',
      state: 'state-1',
      error: '',
      error_description: '  User denied access  ',
    });
    expect(readCallbackParams(params)).toEqual({
      code: 'abc123',
      state: 'state-1',
      error: null,
      errorDescription: 'User denied access',
    });
  });

  it('returns nulls for missing values', () => {
    expect(readCallbackParams(new URLSearchParams())).toEqual({
      code: null,
      state: null,
      error: null,
      errorDescription: null,
    });
  });
});

describe('readErrorParams', () => {
  it('maps error to reason when reason is absent', () => {
    expect(readErrorParams(new URLSearchParams({ error: 'access_denied', code: '403' }))).toEqual({
      reason: 'access_denied',
      code: '403',
    });
  });
});

describe('getMcpErrorCopy', () => {
  it.each([
    ['access_denied', 'Sign-in was cancelled or denied'],
    ['expired', 'Sign-in session expired'],
    ['invalid_state', 'Sign-in session could not be verified'],
    ['completion_failed', "We couldn't complete sign-in"],
    ['network_error', 'Connection error'],
  ])('maps %s to a plain-English explanation', (reason, expectedTitle) => {
    const copy = getMcpErrorCopy({ reason, code: null });
    expect(copy.title).toBe(expectedTitle);
    expect(copy.description.length).toBeGreaterThan(20);
  });

  it('falls back cleanly for unknown reasons and sanitizes references', () => {
    const copy = getMcpErrorCopy({
      reason: '<script>alert(1)</script>',
      code: 'ERR_123!',
    });
    expect(copy.title).toBe("Couldn't connect to Business OS");
    expect(copy.reference).toBe('reason=scriptalert1script, code=ERR_123');
    expect(copy.reference).not.toContain('<');
    expect(copy.reference).not.toContain('>');
  });

  it('omits the reference when neither reason nor code is present', () => {
    expect(getMcpErrorCopy({ reason: null, code: null }).reference).toBeNull();
  });
});

describe('sanitizeReferenceValue', () => {
  it('keeps only safe characters and caps length', () => {
    expect(sanitizeReferenceValue('reason=abc <b>')).toBe('reasonabcb');
    expect(sanitizeReferenceValue('a'.repeat(100))).toHaveLength(64);
    expect(sanitizeReferenceValue('')).toBeNull();
  });
});

describe('truncatePlainText', () => {
  it('collapses whitespace and strips control characters', () => {
    expect(truncatePlainText('  hello\n\n world\u0000 ')).toBe('hello world');
  });

  it('truncates long text with an ellipsis', () => {
    expect(truncatePlainText('a'.repeat(20), 10)).toBe('aaaaaaaaa...');
  });

  it('returns null for empty input', () => {
    expect(truncatePlainText('   ')).toBeNull();
    expect(truncatePlainText(null)).toBeNull();
  });
});

describe('isSafeRedirectTarget', () => {
  it.each([
    'https://client.example.com/callback',
    'http://127.0.0.1:43123/callback',
    'http://localhost:3000/cb?code=1',
  ])('accepts %s', (target) => {
    expect(isSafeRedirectTarget(target)).toBe(true);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    '/mcp/connected',
    '//evil.example/callback',
    '',
    123,
    null,
  ])('rejects %s', (target) => {
    expect(isSafeRedirectTarget(target)).toBe(false);
  });
});

describe('parseCompleteResponse', () => {
  it('parses a client callback response', () => {
    expect(
      parseCompleteResponse({
        mode: 'client_callback',
        redirectTo: 'http://127.0.0.1:43123/callback?code=one&state=two',
      }),
    ).toEqual({
      mode: 'client_callback',
      redirectTo: 'http://127.0.0.1:43123/callback?code=one&state=two',
    });
  });

  it('parses a browser-only response', () => {
    expect(parseCompleteResponse({ mode: 'browser_only' })).toEqual({ mode: 'browser_only' });
  });

  it('parses a consent prompt response', () => {
    expect(
      parseCompleteResponse({
        mode: 'consent_required',
        consent: { clientName: 'T3 Code', redirectOrigin: 'http://127.0.0.1:43123' },
      }),
    ).toEqual({
      mode: 'consent_required',
      consent: { clientName: 'T3 Code', redirectOrigin: 'http://127.0.0.1:43123' },
    });
  });

  it('rejects malformed or unsafe responses', () => {
    expect(parseCompleteResponse(null)).toBeNull();
    expect(parseCompleteResponse({ mode: 'client_callback' })).toBeNull();
    expect(
      parseCompleteResponse({ mode: 'client_callback', redirectTo: 'javascript:alert(1)' }),
    ).toBeNull();
    expect(parseCompleteResponse({ mode: 'unknown' })).toBeNull();
    expect(
      parseCompleteResponse({
        mode: 'consent_required',
        consent: { clientName: 'T3', redirectOrigin: 'javascript:alert(1)' },
      }),
    ).toBeNull();
    expect(
      parseCompleteResponse({ mode: 'consent_required', consent: { clientName: '' } }),
    ).toBeNull();
  });
});
