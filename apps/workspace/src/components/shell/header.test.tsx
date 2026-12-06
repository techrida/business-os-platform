import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/(app)/notifications-bell', () => ({ NotificationsBell: () => null }));
vi.mock('./global-search/global-search', () => ({ GlobalSearch: () => null }));
vi.mock('./shell-state', () => ({ MenuButton: () => null }));

const { Header } = await import('./header');

describe('the account in the header', () => {
  it('names the signed-in person, so two people with the same role read differently', () => {
    const first = renderToStaticMarkup(<Header roles={['finance']} name="Dev Finance" />);
    const second = renderToStaticMarkup(<Header roles={['finance']} name="Dev Finance Two" />);
    expect(second).toContain('Dev Finance Two · Finance');
    expect(first).toContain('Dev Finance · Finance');
    expect(first).not.toContain('Dev Finance Two');
  });

  it('shows the roles alone when the name is unknown', () => {
    const html = renderToStaticMarkup(<Header roles={['finance', 'sales']} name={null} />);
    expect(html).toContain('>Finance, Sales<');
  });
});
