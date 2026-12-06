import type { ReactNode } from 'react';
import { InvoiceHoldDtoSchema, type InvoiceHoldDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { ID } from '../_lib/test-fixtures';

import { HoldCard } from './hold-card';

// The dialogs import the server actions, which import server-only modules.
vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn() }));
// Radix mounts its portal only when a browser opens it; render the dialog's parts in place.
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({
    trigger,
    title,
    description,
    children,
    footer,
  }: Record<'trigger' | 'title' | 'description' | 'children' | 'footer', ReactNode>) => (
    <>
      {trigger}
      <section>
        <h2>{title}</h2>
        <p>{description}</p>
        {children}
        <footer>{footer}</footer>
      </section>
    </>
  ),
  DialogClose: ({ children }: { children: ReactNode }) => children,
}));

let n = 0;
/** A hold as `GET .../holds` answers it, checked against the contract. */
function hold(over: Record<string, unknown> = {}): InvoiceHoldDto {
  n += 1;
  return InvoiceHoldDtoSchema.parse({
    id: `${String(n).padStart(8, '9')}-9999-4999-8999-999999999999`,
    invoiceId: ID,
    kind: 'dispute',
    reason: 'Customer says the quantity is wrong',
    amountDisputed: null,
    status: 'open',
    openedByName: 'Bina Finance',
    openedAt: '2026-12-01T04:00:00.000Z',
    resolvedByName: null,
    resolvedAt: null,
    resolution: null,
    version: 1,
    ...over,
  });
}

function render(holds: InvoiceHoldDto[], canManage = true): string {
  return renderToStaticMarkup(
    <HoldCard
      invoiceId={ID}
      currency="NPR"
      holds={holds}
      canManage={canManage}
      dateFormat="dd MMM yyyy"
      reloadHref={`/invoices/${ID}`}
    />,
  );
}

const textOf = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

describe('HoldCard', () => {
  it('says the invoice is not on hold and offers Put on hold to a manager', () => {
    const out = textOf(render([]));
    expect(out).toContain('Hold');
    expect(out).toContain('This invoice is not on hold.');
    expect(out).toContain('Put on hold');
    expect(out).toContain('Put this invoice on hold');
    expect(out).toContain('Dispute');
    expect(out).toContain('On hold');
    expect(out).toContain('Reason');
    expect(out).not.toContain('Resolve');
  });

  it('shows the open hold with kind, reason, amount and opener, and offers Resolve', () => {
    const out = textOf(render([hold({ amountDisputed: '400.00' })]));
    expect(out).toContain('Dispute');
    expect(out).toContain('Customer says the quantity is wrong');
    expect(out).toContain('Amount in dispute: NPR 400.00');
    expect(out).toContain('Opened by Bina Finance');
    expect(out).toContain('Resolve');
    expect(out).not.toContain('Put on hold');
    expect(out).not.toContain('This invoice is not on hold.');
  });

  it('shows earlier holds with their resolution', () => {
    const out = textOf(
      render([
        hold({
          status: 'resolved',
          resolvedByName: 'Bina Finance',
          resolvedAt: '2026-12-02T04:00:00.000Z',
          resolution: 'Credit note issued',
          version: 2,
        }),
      ]),
    );
    expect(out).toContain('This invoice is not on hold.');
    expect(out).toContain('Earlier holds');
    expect(out).toContain('Resolved');
    expect(out).toContain('Resolution: Credit note issued');
    expect(out).toContain('Resolved by Bina Finance');
  });

  it('shows no button to a role without the grant', () => {
    const html = render([hold()], false);
    expect(html).not.toContain('Put on hold');
    expect(html).not.toContain('Resolve');
    expect(textOf(html)).toContain('Customer says the quantity is wrong');
  });
});
