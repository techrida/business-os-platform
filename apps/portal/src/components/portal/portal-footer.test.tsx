import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { PortalFooter } from './portal-footer';

it('links to the public source repository in the profile dialog footer', () => {
  const html = renderToStaticMarkup(<PortalFooter />);
  expect(html).toContain('<footer');
  expect(html).toContain('href="https://github.com/techrida/business-os-platform"');
  expect(html).toContain('target="_blank" rel="noopener noreferrer"');
  expect(html).toContain('>Source code (AGPL-3.0)</a>');
});
