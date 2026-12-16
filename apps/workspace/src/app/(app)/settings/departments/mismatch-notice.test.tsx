import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DepartmentMismatchNotice } from './mismatch-notice';

describe('department mismatch notice', () => {
  it('links to the People gaps list only when a mismatch exists', () => {
    const html = renderToStaticMarkup(<DepartmentMismatchNotice mismatch />);
    expect(html).toContain('Department differs from the HR record');
    expect(html).toContain('href="/people/gaps"');
    expect(renderToStaticMarkup(<DepartmentMismatchNotice mismatch={false} />)).toBe('');
  });
});
