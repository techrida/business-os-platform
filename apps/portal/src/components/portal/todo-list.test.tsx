import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { TodoList } from './todo-list';

describe('TodoList', () => {
  it('heading with count, rows with action, empty text', () => {
    const html = renderToStaticMarkup(
      <TodoList
        items={[
          {
            id: 'x',
            title: 'Invoice I-1 due today',
            detail: 'NPR 1.00',
            href: '/payments/new?invoice=1',
            action: 'Send payment proof',
          },
        ]}
        emptyText="Nothing needs you right now."
      />,
    );
    expect(html).toContain('To do (1)');
    expect(html).toContain('Invoice I-1 due today');
    expect(html).toContain('NPR 1.00');
    expect(html).toContain('href="/payments/new?invoice=1"');
    expect(html).toContain('>Send payment proof</a>');
    expect(html).toContain('aria-label="Send payment proof: Invoice I-1 due today"');

    const empty = renderToStaticMarkup(
      <TodoList items={[]} emptyText="Nothing needs you right now." />,
    );
    expect(empty).toContain('To do (0)');
    expect(empty).toContain('Nothing needs you right now.');
    expect(empty).not.toContain('<ul');
  });
});
