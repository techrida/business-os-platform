// @vitest-environment jsdom
import { Component, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FormAction } from '@/components/p2/crm/types';
import { LeadForm } from '@/components/p2/crm/lead-form';
import { setRecoveryAccount } from '@/lib/form-recovery';
import { click, fill, mountForm, settle } from '@/test/form-interactions';

const location = vi.hoisted(() => ({ pathname: '/leads/new' }));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => location.pathname,
}));

const { FormRecovery } = await import('./form-recovery');
const { default: RootError } = await import('@/app/error');

class Boundary extends Component<{ children: ReactNode }, { error: unknown }> {
  override state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  override render() {
    if (this.state.error) return <RootError error={this.state.error} retry={vi.fn()} />;
    return this.props.children;
  }
}

afterEach(() => {
  setRecoveryAccount(null);
  window.history.replaceState(null, '', '/');
});

describe('Create Lead in the workspace shell', () => {
  it('keeps the typed lead fields in memory and shows the stale tab prompt when the Server Action is missing', async () => {
    window.history.replaceState(null, '', '/leads/new');
    setRecoveryAccount('user-a');
    const { UnrecognizedActionError } =
      await import('next/dist/client/components/unrecognized-action-error');
    const action = vi
      .fn<FormAction>()
      .mockRejectedValue(
        new UnrecognizedActionError(
          'Server Action "abc" was not found on the server. \nRead more: https://nextjs.org/docs/messages/failed-to-find-server-action',
        ),
      );
    const view = await mountForm(
      <FormRecovery account="user-a">
        <Boundary>
          <LeadForm
            action={action}
            sources={[{ label: 'Referral', value: 'referral' }]}
            owners={[]}
            enabledCurrencies={['NPR', 'USD']}
            idempotencyKey="44444444-4444-4444-8444-444444444444"
          />
        </Boundary>
      </FormRecovery>,
    );
    try {
      const inputFor = (label: string) => {
        const found = Array.from(view.container.querySelectorAll('label')).find(
          (element) => element.textContent?.trim() === label,
        );
        return document.getElementById(found?.htmlFor ?? '') as HTMLInputElement | null;
      };
      await fill(inputFor('Lead title'), 'Real lead typed');
      await fill(inputFor('Company or organization'), 'Binford Ltd.');
      await fill(inputFor('Contact person'), 'Sunita Shrestha');
      await fill(inputFor('Email'), 'sunita@binford.example');
      await click(view.container.querySelector('button[type="submit"]'));
      await settle();

      expect(view.container.textContent).toContain('This tab is out of date');
      expect(view.container.textContent).toContain('Open fresh copy');
      expect(view.container.textContent).toContain('Unsaved entries from this tab');
      expect(view.container.textContent).toContain('Real lead typed');
      expect(view.container.textContent).toContain('Binford Ltd.');
      expect(view.container.textContent).toContain('Sunita Shrestha');
      expect(view.container.textContent).toContain('sunita@binford.example');
    } finally {
      await view.unmount();
    }
  });
});
