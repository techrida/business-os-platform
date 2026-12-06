import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RecordHistoryLink } from './record-history-link';

// "View history" on any record page (X-S02): the audit log filtered to that record, for audit.read holders only.

describe('RecordHistoryLink', () => {
  it('links to the audit log filtered to the record', () => {
    const html = renderToStaticMarkup(
      <RecordHistoryLink
        entityType="approval_request"
        entityId="abc/1"
        can={(p) => p === 'audit.read'}
      />,
    );
    expect(html).toBe(
      '<a href="/settings/audit?entityType=approval_request&amp;entityId=abc%2F1">View history</a>',
    );
  });

  it('renders nothing without audit.read', () => {
    expect(
      renderToStaticMarkup(<RecordHistoryLink entityType="x" entityId="1" can={() => false} />),
    ).toBe('');
  });
});
