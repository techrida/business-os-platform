import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { SessionUnavailableError } from '@/lib/session-unavailable';

import NewInvoiceError from './(app)/invoices/new/error';
import NewQuotationError from './(app)/quotations/new/error';
import RootError from './error';

describe('root error boundary', () => {
  it('offers Retry for a session failure with only its production digest', () => {
    const retry = vi.fn();
    const { digest } = new SessionUnavailableError();
    const html = renderToStaticMarkup(<RootError error={{ digest }} retry={retry} />);
    expect(html).toContain('Session check temporarily unavailable');
    expect(html).toContain('>Retry</button>');
    expect(retry).not.toHaveBeenCalled();
  });

  it('shows a generic retry for unrelated failures', () => {
    const html = renderToStaticMarkup(<RootError error={new Error('private')} retry={vi.fn()} />);
    expect(html).toContain('This page did not open');
    expect(html).not.toContain('private');
  });

  it('shows the stale tab recovery prompt for a missing Server Action, with no generic retry', () => {
    const retry = vi.fn();
    const error = Object.assign(new Error('Server Action "abc" was not found on the server.'), {
      name: 'UnrecognizedActionError',
    });
    const html = renderToStaticMarkup(<RootError error={error} retry={retry} />);
    expect(html).toContain('This tab is out of date');
    expect(html).toContain('Business OS was updated after this tab opened. Nothing was saved.');
    expect(html).toContain('Open fresh copy');
    expect(html).toContain('Reload this tab');
    expect(html).not.toContain('This page did not open');
    expect(html).not.toContain('Server Action');
    expect(html).not.toContain('Reference:');
    expect(retry).not.toHaveBeenCalled();
  });

  it('segment error boundaries also render stale tab recovery for missing Server Actions', () => {
    const error = Object.assign(new Error('Server Action "abc" was not found on the server.'), {
      name: 'UnrecognizedActionError',
    });
    const invoiceHtml = renderToStaticMarkup(
      <NewInvoiceError error={error} reset={vi.fn()} retry={vi.fn()} />,
    );
    const quoteHtml = renderToStaticMarkup(<NewQuotationError error={error} retry={vi.fn()} />);
    for (const html of [invoiceHtml, quoteHtml]) {
      expect(html).toContain('This tab is out of date');
      expect(html).toContain('Open fresh copy');
      expect(html).toContain('Reload this tab');
    }
  });

  it('reads constants from @bos/contracts/constants without value-importing the zod barrel', () => {
    for (const file of [
      join(__dirname, 'error.tsx'),
      join(__dirname, '../components/page-error-report.ts'),
    ]) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/import\s+(?!type\s)[^'"]*from\s+['"]@bos\/contracts['"]/);
    }
  });
});
