import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { PeopleHubLayout } = await import('./people-hub-layout');

const viewer = {
  grants: new Map([['leave.read', 'all'] as const]),
  employeeId: 'e1',
  directReportCount: 2,
};

describe('PeopleHubLayout', () => {
  it('renders the title, description and children', () => {
    const html = renderToStaticMarkup(
      <PeopleHubLayout
        hub="leave"
        title="Leave"
        description="d"
        activeHref="/leave"
        viewer={viewer}
      >
        child
      </PeopleHubLayout>,
    );
    expect(html).toContain('Leave');
    expect(html).toContain('d');
    expect(html).toContain('child');
  });

  it('draws no tab bar when no tabs are available', () => {
    const html = renderToStaticMarkup(
      <PeopleHubLayout
        hub="leave"
        title="Leave"
        description="d"
        activeHref="/leave"
        viewer={{ grants: new Map(), employeeId: null, directReportCount: 0 }}
      >
        child
      </PeopleHubLayout>,
    );
    expect(html).not.toContain('<nav');
  });
});
