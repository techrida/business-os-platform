// The terms and conditions panel of the purchase order page (S04): the order's terms as printed on its PDF, or a
// line saying there are none.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { TermsPanel } from './terms-panel';

describe('TermsPanel', () => {
  it('shows the terms, or says there are none', () => {
    const withTerms = renderToStaticMarkup(
      <TermsPanel termsText={'Net 30\nDeliver to Teku'} draft={false} />,
    );
    expect(withTerms).toContain('Terms and conditions');
    expect(withTerms).toContain('Net 30\nDeliver to Teku');
    expect(withTerms).not.toContain('These are the default terms.');

    const none = renderToStaticMarkup(<TermsPanel termsText={null} draft={false} />);
    expect(none).toContain('This order has no terms and conditions.');

    const draft = renderToStaticMarkup(<TermsPanel termsText="Standard terms" draft />);
    expect(draft).toContain('These are the default terms.');
  });
});
