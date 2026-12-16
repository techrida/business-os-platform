// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, fill, mountForm } from '@/test/form-interactions';

import { RowMenu } from '@/components/ui/row-menu';
import { listedOptions, pickBox, pickByTyping } from './pick-existing.test-helpers';
import { purchaseRequestRowMenuItems, rfqRowMenuItems } from './row-menu-items';
import type { RfqFormState } from './rfqs/_lib/state';

const search = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('./vendor-searcher', () => ({ searchApprovedVendors: search.run }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { RfqForm } = await import('./rfqs/_components/rfq-form');
const REQUEST = '11111111-1111-4111-8111-111111111111';
const SEARCHED_VENDOR = '22222222-2222-4222-8222-222222222222';

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
  search.run.mockReset().mockResolvedValue([{ id: SEARCHED_VENDOR, label: 'Karnali Metals' }]);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('procurement row menus and vendor invitations', () => {
  it('shows View and Edit for an editable request, and only View for a submitted request', async () => {
    const draftItems = purchaseRequestRowMenuItems('/procurement/requests/1', 'draft', true);
    expect(draftItems.map((item) => item.label)).toEqual(['View', 'Edit']);
    mounted = await mountForm(<RowMenu label="Actions for Draft request" items={draftItems} />);
    await click(document.querySelector('button[aria-label="Actions for Draft request"]'));
    expect(Array.from(document.querySelectorAll('a')).map((a) => a.textContent)).toEqual([
      'View',
      'Edit',
    ]);
    await mounted.unmount();
    mounted = undefined;

    mounted = await mountForm(
      <RowMenu
        label="Actions for Submitted request"
        items={purchaseRequestRowMenuItems('/procurement/requests/2', 'submitted', true)}
      />,
    );
    await click(document.querySelector('button[aria-label="Actions for Submitted request"]'));
    expect(Array.from(document.querySelectorAll('a')).map((a) => a.textContent)).toEqual(['View']);
  });

  it('shows Record quotation only for an open RFQ with sourcing access', async () => {
    mounted = await mountForm(
      <RowMenu
        label="Actions for RFQ-1"
        items={rfqRowMenuItems('/procurement/rfqs/1', 'open', true)}
      />,
    );
    await click(document.querySelector('button[aria-label="Actions for RFQ-1"]'));
    expect(Array.from(document.querySelectorAll('a')).map((a) => a.textContent)).toEqual([
      'View',
      'Record quotation',
    ]);
    await mounted.unmount();
    mounted = undefined;

    mounted = await mountForm(
      <RowMenu
        label="Actions for closed RFQ"
        items={rfqRowMenuItems('/procurement/rfqs/2', 'closed', true)}
      />,
    );
    await click(document.querySelector('button[aria-label="Actions for closed RFQ"]'));
    expect(Array.from(document.querySelectorAll('a')).map((a) => a.textContent)).toEqual(['View']);
  });

  it('adds and removes a vendor found by server search, with one posted vendor id', async () => {
    const action = (previous: RfqFormState) => Promise.resolve(previous);
    mounted = await mountForm(
      <RfqForm
        action={action}
        idempotencyKey="key-1"
        requests={[{ id: REQUEST, label: 'PR-1' }]}
        vendors={[{ id: '33333333-3333-4333-8333-333333333333', name: 'Himal Traders' }]}
        vendorSearch
        initialRequestId={REQUEST}
        cancelHref="/procurement/rfqs"
        reloadHref="/procurement/rfqs/new"
      />,
    );
    const picker = pickBox(mounted.container, 'vendorPick');
    await fill(picker, 'Karnali');
    await vi.waitFor(() => expect(search.run).toHaveBeenCalledWith('Karnali', expect.anything()));
    await vi.waitFor(() => expect(listedOptions()).toContain('Karnali Metals'));
    await pickByTyping(mounted.container, 'vendorPick', 'Karnali', 'Karnali Metals');
    expect(mounted.container.textContent).toContain('Invited vendors (1 chosen)');
    expect(
      mounted.container.querySelector<HTMLInputElement>('input[name="vendorIds"]')?.value,
    ).toBe(SEARCHED_VENDOR);
    await click(mounted.container.querySelector('button[aria-label="Remove Karnali Metals"]'));
    expect(mounted.container.querySelector('input[name="vendorIds"]')).toBeNull();
    expect(mounted.container.textContent).toContain('Invited vendors (0 chosen)');
  });
});
